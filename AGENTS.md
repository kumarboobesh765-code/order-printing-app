# Shopify app development

This app is scaffolded from the Shopify React Router template (cloned from
the shoppable-reels app base, reels code stripped). Codename
order-printing-app; branding only in `app/config/branding.ts`.

Use the [Shopify AI Toolkit](https://shopify.dev/docs/apps/build/ai-toolkit)
for all Shopify API and platform work — do not add tooling to this repo.

House rules:
- Delivery via private GitHub repo + `git pull` on Ajith's Windows machine
  (`C:\Shopifyapp\order-printing-app`); no zips.
- Never commit `.env`, linked `shopify.app.toml`, or `prisma/dev.sqlite`.
- Print history stores order IDs/names only — no customer PII.
- Free plan hard-stops at its limit; never auto-charge.
