// Stripe webhook: verifies the signature, then activates or ends Premium. Inactive until STRIPE_WEBHOOK_SECRET is set.
import { admin, grantPremium } from "../_shared/admin.ts";

async function verify(raw: string, header: string, secret: string) {
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]));
  const t = parts["t"]; const sigs = header.split(",").filter((x) => x.startsWith("v1=")).map((x) => x.slice(3));
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${t}.${raw}`)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.includes(hex);
}

Deno.serve(async (req) => {
  const secret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  if (!secret) return new Response("not configured", { status: 503 });
  const raw = await req.text();
  if (!(await verify(raw, req.headers.get("stripe-signature") ?? "", secret))) return new Response("bad signature", { status: 400 });
  const ev = JSON.parse(raw);
  const db = admin();
  const o = ev.data?.object ?? {};
  const now = new Date().toISOString();
  if (ev.type === "invoice.paid") {
    const meta = o.subscription_details?.metadata ?? o.parent?.subscription_details?.metadata ?? {};
    const userId = meta.user_id; const intentId = meta.intent_id;
    const { data: intent } = intentId ? await db.from("checkout_intents").select("billing").eq("id", intentId).maybeSingle() : { data: null };
    const billing = (intent?.billing ?? "m") as "m" | "y";
    const { error } = await db.from("payments").insert({ user_id: userId ?? null, provider: "stripe", txn_id: o.id, kind: "invoice", status: "paid", amount: (o.amount_paid ?? 0) / 100, currency: String(o.currency ?? "").toUpperCase(), payer_email: o.customer_email, raw: ev });
    if (error && String(error.code) === "23505") return new Response("dup");
    if (userId) {
      const until = await grantPremium(db, userId, billing);
      const subId = typeof o.subscription === "string" ? o.subscription : (o.parent?.subscription_details?.subscription ?? o.id);
      await db.from("subscriptions").upsert({ user_id: userId, provider: "stripe", provider_sub_id: subId, billing, status: "active", amount: (o.amount_paid ?? 0) / 100, currency: String(o.currency ?? "").toUpperCase(), current_period_end: until.toISOString(), updated_at: now }, { onConflict: "provider,provider_sub_id" });
      if (intentId) await db.from("checkout_intents").update({ completed_at: now }).eq("id", intentId).is("completed_at", null);
    }
  } else if (ev.type === "customer.subscription.deleted" || ev.type === "customer.subscription.updated") {
    const status = ev.type.endsWith("deleted") ? "ended" : (o.cancel_at_period_end ? "cancelled" : o.status);
    await db.from("subscriptions").update({ status, updated_at: now }).eq("provider", "stripe").eq("provider_sub_id", o.id);
  } else if (ev.type === "charge.refunded") {
    const userId = o.metadata?.user_id;
    if (userId) await db.from("profiles").update({ plan_until: now }).eq("id", userId);
  }
  return new Response("ok");
});
