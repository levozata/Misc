// Card payments (Stripe Checkout). Stays off until STRIPE_SECRET_KEY is set and app_config.card_enabled = true.
import { admin, config, cors, json, userFromRequest } from "../_shared/admin.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  const db = admin();
  const cfg = await config(db);
  if (!key || cfg.card_enabled !== true || cfg.payments_enabled !== true) return json({ error: "card_not_enabled" }, 503);
  const user = await userFromRequest(req, db);
  if (!user) return json({ error: "not_signed_in" }, 401);
  const { intent_id, return_url } = await req.json().catch(() => ({}));
  const { data: intent } = await db.from("checkout_intents").select("id,user_id,billing,amount,currency").eq("id", intent_id).maybeSingle();
  if (!intent || intent.user_id !== user.id) return json({ error: "bad_intent" }, 400);
  const origin = (() => { try { return new URL(return_url).origin; } catch { return "https://encheres-immo-vert.vercel.app"; } })();
  const f = new URLSearchParams({
    mode: "subscription",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": String(intent.currency).toLowerCase(),
    "line_items[0][price_data][unit_amount]": String(Math.round(Number(intent.amount) * 100)),
    "line_items[0][price_data][recurring][interval]": intent.billing === "y" ? "year" : "month",
    "line_items[0][price_data][product_data][name]": intent.billing === "y" ? "Enchères Immo Premium (annuel)" : "Enchères Immo Premium (mensuel)",
    client_reference_id: user.id,
    customer_email: user.email ?? "",
    "metadata[intent_id]": intent.id,
    "subscription_data[metadata][intent_id]": intent.id,
    "subscription_data[metadata][user_id]": user.id,
    success_url: origin + "/#merci",
    cancel_url: origin + "/#tarifs",
    locale: "auto",
  });
  const r = await fetch("https://api.stripe.com/v1/checkout/sessions", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" }, body: f });
  const s = await r.json();
  if (!r.ok) return json({ error: "stripe_error", detail: s?.error?.message }, 502);
  return json({ url: s.url });
});
