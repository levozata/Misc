// PayPal Instant Payment Notification listener for "Subscribe" buttons (PayPal Payments Standard).
// PayPal posts here after each subscription event. We verify the message with PayPal before trusting it,
// check that the money went to our account in EUR at the advertised price, then activate Premium.
import { admin, config, grantPremium } from "../_shared/admin.ts";

const VERIFY = { live: "https://ipnpb.paypal.com/cgi-bin/webscr", sandbox: "https://ipnpb.sandbox.paypal.com/cgi-bin/webscr" };
const ok = () => new Response("OK", { status: 200 });

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const raw = await req.text();
  const p = new URLSearchParams(raw);
  const db = admin();
  const cfg = await config(db);
  const sandbox = p.get("test_ipn") === "1";
  if (sandbox && !cfg.paypal?.sandbox) { console.log("sandbox IPN ignored in live mode"); return ok(); }

  // 1. Verify with PayPal (echo the message back, prefixed with cmd=_notify-validate)
  const v = await fetch(sandbox ? VERIFY.sandbox : VERIFY.live, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "encheres-immo-ipn" },
    body: "cmd=_notify-validate&" + raw,
  });
  const verdict = (await v.text()).trim();
  if (verdict !== "VERIFIED") { console.warn("IPN not verified:", verdict); return ok(); }

  // 2. Money must have gone to our PayPal account
  const business = String(cfg.paypal?.business ?? "").toLowerCase();
  const receiver = (p.get("receiver_email") ?? p.get("business") ?? "").toLowerCase();
  if (!business || receiver !== business) { console.warn("IPN for another receiver:", receiver); return ok(); }

  const type = p.get("txn_type") ?? "";
  const intentId = p.get("custom") ?? "";
  const fields0 = Object.fromEntries(p.entries());

  // Private-sale listing fee (one-off "Buy Now" payment), custom = "pv:<listing id>"
  if (intentId.startsWith("pv:")) {
    const lid = intentId.slice(3);
    const prices0 = cfg.prices ?? {};
    if (p.get("payment_status") === "Completed") {
      const gross = Number(p.get("mc_gross")), cur = p.get("mc_currency") ?? "";
      const { data: l } = await db.from("pv_listings").select("id,owner").eq("id", lid).maybeSingle();
      const { error: dup } = await db.from("payments").insert({ user_id: l?.owner ?? null, provider: "paypal", txn_id: p.get("txn_id") ?? crypto.randomUUID(), kind: "listing_fee", status: "Completed", amount: gross, currency: cur, payer_email: p.get("payer_email"), raw: fields0 });
      if (dup && String(dup.code) === "23505") return ok();
      if (l && cur === (prices0.currency ?? "EUR") && Math.abs(gross - Number(prices0.pv)) < 0.01) await db.rpc("pv_mark_fee", { p_listing: lid });
      else console.warn("listing fee mismatch", lid, gross, cur);
    }
    return ok();
  }
  const subId = p.get("subscr_id") ?? "";
  const { data: intent } = intentId
    ? await db.from("checkout_intents").select("id,user_id,billing,amount,currency").eq("id", intentId).maybeSingle()
    : { data: null };
  let userId: string | null = intent?.user_id ?? null;
  let billing: "m" | "y" | null = (intent?.billing as "m" | "y") ?? null;
  if (!userId && subId) {
    const { data: s } = await db.from("subscriptions").select("user_id,billing").eq("provider", "paypal").eq("provider_sub_id", subId).maybeSingle();
    userId = s?.user_id ?? null; billing = (s?.billing as "m" | "y") ?? billing;
  }
  const prices = cfg.prices ?? { m: 14, y: 108, currency: "EUR" };
  const fields = Object.fromEntries(p.entries());
  const now = new Date().toISOString();

  if (type === "subscr_signup") {
    const amt = Number(p.get("mc_amount3") ?? p.get("amount3"));
    if (!userId || !billing) { console.warn("signup without known intent", intentId); return ok(); }
    await db.from("subscriptions").upsert({ user_id: userId, provider: "paypal", provider_sub_id: subId, billing, status: "active", amount: amt, currency: p.get("mc_currency"), updated_at: now }, { onConflict: "provider,provider_sub_id" });
    await db.from("checkout_intents").update({ completed_at: now }).eq("id", intentId);
    return ok();
  }

  if (type === "subscr_payment" || type === "web_accept") {
    const txn = p.get("txn_id") ?? "";
    const gross = Number(p.get("mc_gross"));
    const currency = p.get("mc_currency") ?? "";
    const status = p.get("payment_status") ?? "";
    const expected = billing ? Number(prices[billing]) : NaN;
    const { error: dup } = await db.from("payments").insert({ user_id: userId, provider: "paypal", txn_id: txn, kind: type, status, amount: gross, currency, payer_email: p.get("payer_email"), raw: fields });
    if (dup) { console.log("duplicate or failed insert", txn, dup.message); if (String(dup.code) === "23505") return ok(); }
    if (status !== "Completed") return ok();
    if (!userId || !billing) { console.warn("payment without known user", txn); return ok(); }
    if (currency !== (prices.currency ?? "EUR") || Math.abs(gross - expected) > 0.009) { console.warn("unexpected amount", gross, currency, expected); return ok(); }
    const until = await grantPremium(db, userId, billing);
    if (subId) await db.from("subscriptions").upsert({ user_id: userId, provider: "paypal", provider_sub_id: subId, billing, status: "active", amount: gross, currency, current_period_end: until.toISOString(), updated_at: now }, { onConflict: "provider,provider_sub_id" });
    if (intentId) await db.from("checkout_intents").update({ completed_at: now }).eq("id", intentId).is("completed_at", null);
    return ok();
  }

  if (["subscr_cancel", "subscr_eot", "subscr_failed", "subscr_suspended"].includes(type) && subId) {
    const status = { subscr_cancel: "cancelled", subscr_eot: "ended", subscr_failed: "past_due", subscr_suspended: "suspended" }[type]!;
    await db.from("subscriptions").update({ status, updated_at: now }).eq("provider", "paypal").eq("provider_sub_id", subId);
    return ok(); // Premium stays until the paid period ends (plan_until)
  }

  // Refunds and reversals end Premium now
  const ps = p.get("payment_status") ?? "";
  if (["Refunded", "Reversed"].includes(ps)) {
    await db.from("payments").insert({ user_id: userId, provider: "paypal", txn_id: p.get("txn_id") ?? crypto.randomUUID(), kind: "refund", status: ps, amount: Number(p.get("mc_gross")), currency: p.get("mc_currency"), raw: fields });
    if (userId) await db.from("profiles").update({ plan_until: now }).eq("id", userId);
  }
  return ok();
});
