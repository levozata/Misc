# Enchères Immo — backend (Supabase, project `encheres-immo`, Paris)

Project ref: `fqfuhxsnphbuwxfgrjdm` · organisation “The Thick Data” · region eu-west-3.
The public site (Vercel) talks to it from the browser with the publishable key; the claude.ai artifact stays a prototype and never calls it.

## Tables (all with row-level security)
| Table | What | Who can read / write |
|---|---|---|
| `profiles` | one row per account: e-mail, name, language, plan, `plan_until`, billing, `is_admin` | user reads own; user may update only name / lang / last_seen; plan fields only by payment functions |
| `user_state` | the app’s saved data (favourites, auction files, alerts, settings) as key → JSON | own rows only |
| `consents` | append-only consent log (terms, digest e-mail, terms of sale, withdrawal acknowledgement, waitlist, cancellation) | user inserts / reads own; admins read |
| `checkout_intents` | what the buyer accepted before leaving for PayPal / card; price is set by the database, not the browser | own |
| `subscriptions`, `payments` | written only by `paypal-ipn` / `stripe-webhook`; payments are kept 10 years, detached from deleted accounts | own; admins read |
| `leads` | Premium waitlist and future partner requests, each linked to a consent | own; admins read |
| `feedback` | feedback form (anyone can send) | admins read |
| `app_config` | switches and prices, public read: `payments_enabled`, `card_enabled`, `ai_enabled`, `email_enabled`, `team_enabled`, `prices`, `paypal`, `terms_version`, `legal_complete` | edit in the dashboard (Table editor) |
| `admin_emails` | e-mails that become admin at sign-up (levantropov@gmail.com) | nobody via the API |

Storage bucket `vault` (private, 20 MB/file, PDF / images / Word / text): each user can only touch `vault/<their user id>/…`.
RPC: `delete_my_account()` (erases the account and everything linked; the app first removes the user’s vault files), `request_cancel()`.

## Edge functions (`supabase/functions`)
- `paypal-ipn` — PayPal IPN listener. Verifies each message with PayPal, checks receiver = `app_config.paypal.business`, currency EUR and the advertised price, then sets Premium for one month / one year (+3 days grace). Handles signup, payment, cancel, end of term, failure, refund.
- `stripe-checkout`, `stripe-webhook` — card payments by Stripe Checkout. Off until `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are set and `card_enabled = true`. Until then, “Carte bancaire” goes through PayPal’s guest card checkout.
- `ccv-summary` — Premium AI summary of a cahier des conditions de vente. Off until `ANTHROPIC_API_KEY` is set and `ai_enabled = true`.

## To go live with payments
1. Fill the blanks in the legal pages (`#mentions-legales`, `#cgv`, `#confidentialite`): seller identity, address, SIRET, VAT line, contact e-mail, consumer mediator.
2. PayPal account levantropov@gmail.com must be a **Business** account (subscriptions and guest card payments need it). In PayPal › Account settings › Website payments: turn on “PayPal account optional” (card without a PayPal account) and Instant Payment Notifications (any URL; each button sends its own `notify_url`).
3. Supabase › Authentication › Sign In / Providers › Email: turn **Confirm email** off, or connect your own SMTP (the built-in sender is limited to a few e-mails per hour, which blocks sign-ups).
4. Supabase › Table editor › `app_config`: set `payments_enabled` to `true`. The site reads it live; no redeploy.
5. Do one real €14 monthly payment and refund it from PayPal: Premium should switch on, then off, and both appear in Admin › Live data.
6. Before real customers: Supabase Pro plan (free projects pause after 7 days without activity).

Optional later: Stripe keys + `card_enabled`; Anthropic key + `ai_enabled`; an e-mail provider for alert digests + `email_enabled`.
