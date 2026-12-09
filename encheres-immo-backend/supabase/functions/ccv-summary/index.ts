// Premium: AI summary of a "cahier des conditions de vente". Off until ANTHROPIC_API_KEY is set.
import { admin, cors, json, userFromRequest } from "../_shared/admin.ts";

const PROMPTS: Record<string, string> = {
  fr: "Tu aides un particulier qui envisage d'enchérir. Résume ce cahier des conditions de vente en français, en 8 à 12 puces courtes : occupation et baux, frais préalables et émoluments, conditions de consignation et de paiement, servitudes et charges, diagnostics, copropriété et procédures, points inhabituels. Cite l'article quand il existe. Ne donne aucun conseil juridique ; termine par « À faire valider par votre avocat ».",
  en: "You help a private buyer considering a French court auction. Summarise these conditions of sale in English in 8 to 12 short bullets: occupancy and leases, prior costs and fees, deposit and payment terms, easements and charges, surveys, co-ownership and proceedings, anything unusual. Cite the article where there is one. Give no legal advice; end with “To be confirmed by your lawyer”.",
  tr: "Fransız mahkeme ihalesine katılmayı düşünen bir bireye yardım ediyorsun. Bu satış şartnamesini Türkçe, 8–12 kısa maddede özetle: kullanım ve kira, ön masraflar ve ücretler, teminat ve ödeme koşulları, irtifaklar ve yükler, teşhisler, kat mülkiyeti ve davalar, olağandışı noktalar. Varsa madde numarasını belirt. Hukuki tavsiye verme; “Avukatınızla teyit edin” diye bitir.",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json({ error: "ai_not_configured" }, 503);
  const db = admin();
  const user = await userFromRequest(req, db);
  if (!user) return json({ error: "not_signed_in" }, 401);
  const { data: prem } = await db.rpc("is_premium", { uid: user.id });
  if (!prem) return json({ error: "premium_required" }, 402);
  const { text, lang } = await req.json().catch(() => ({}));
  if (typeof text !== "string" || text.trim().length < 200) return json({ error: "text_too_short" }, 400);
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: Deno.env.get("ANTHROPIC_MODEL") ?? "claude-sonnet-5-5", max_tokens: 1500, system: PROMPTS[lang] ?? PROMPTS.fr, messages: [{ role: "user", content: text.slice(0, 180000) }] }),
  });
  const out = await r.json();
  if (!r.ok) return json({ error: "ai_error", detail: out?.error?.message }, 502);
  return json({ summary: (out.content ?? []).map((c: { text?: string }) => c.text ?? "").join("") });
});
