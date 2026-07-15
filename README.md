# Ad Content Portal → ActiveCampaign

A hosted web form where advertising clients submit images, links, and text for
sponsored emails. Each submission becomes a **draft campaign** in your
ActiveCampaign account, built on Block Club's ad template. Nothing sends
automatically — you review every draft.

## Files

- `index.html` — the client-facing form (live preview, drag-to-reorder blocks)
- `netlify/functions/submit.js` — serverless function that talks to ActiveCampaign
- `master-template.html` — paste-ready HTML for the master AC campaign,
  matched to Block Club's production ad emails
- `netlify.toml` — Netlify config
- `SETUP_GUIDE.md` — step-by-step deployment instructions

## How it works

1. Client opens the form, fills in content, picks banner color/link, adjusts
   fonts/colors/block order, and watches a live preview.
2. Images upload directly to Cloudinary (free tier) and come back as URLs.
3. On submit, the Netlify function:
   - checks the access code,
   - rebuilds the email HTML server-side (sanitized — client HTML is never trusted),
   - duplicates your "master" AC campaign,
   - renames the copy `AD: <Business> (<date>)`,
   - fills the banner tokens (`%%CLIENT_NAME%%`, `%%BANNER_COLOR%%`, `%%BANNER_LINK%%`),
   - injects the ad content between `<!-- AD_CONTENT_START -->` / `<!-- AD_CONTENT_END -->`,
   - sets the subject line and preheader.
4. The draft appears in ActiveCampaign → Campaigns for your review.

See `SETUP_GUIDE.md` for full setup. Quick reference of Netlify env vars:

| Variable | Value |
|---|---|
| `AC_BASE_URL` | `https://youraccount.api-us1.com` (no trailing slash) |
| `AC_API_KEY` | your AC API key |
| `AC_MASTER_CAMPAIGN_ID` | ID of the master draft campaign |
| `CLIENT_ACCESS_CODE` | any code you choose; give it to advertisers |

## Reviewing a submission

ActiveCampaign → Campaigns → `AD: <Business> (<date>)` → **Test & Preview**.
Don't re-open the copy in the visual editor (AC limitation: the editor doesn't
show API-made changes and may overwrite them). Assign a list, schedule, send.

## Adjusting the tool

- Block types/defaults: `index.html` (`DEFAULTS`, `addBlock(...)` calls at bottom).
- Email markup generator: `buildAdHtml()` — exists in both `index.html`
  (preview) and `submit.js` (authoritative). Keep in sync.
- Font/size allow-lists: the `<select>`s in `index.html` and `safeFont()` /
  `headlineSize` check in `submit.js`.

## Security notes

- The AC API key lives only in Netlify env vars — never in the client page.
- The server validates URLs (http/https only), colors, and fonts, and escapes
  all text — clients can't inject scripts or arbitrary HTML into your emails.
- Rotate `CLIENT_ACCESS_CODE` between campaigns if you like (update env var,
  redeploy).
