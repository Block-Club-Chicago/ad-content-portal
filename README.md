# Ad Content Portal → Approval Workflow → ActiveCampaign

Hosted on Block Club Chicago's Netlify (project: ad-content-portal-ycud).

A hosted web form where advertising clients submit images, links, and text for
sponsored emails. Every submission goes through a **staff + client approval
workflow** with Slack notifications, and only becomes a **draft campaign** in
ActiveCampaign after final approval. Nothing sends automatically.

## The workflow

```
Advertiser submits (New submission tab)
        │  Slack: "Content draft received for <Business>"  [Review & approve] [Edit] [Preview]
        ▼
   staff_review ──(staff Approve)──► client_review
        │                                 │  Slack: "ready for client approval"  [Open client approval]
   (staff Edit)                           │
                                          ├─(client Approve)─► EXPORTED → AC draft + Slack "Ready to schedule"
                                          └─(client Revise)─► revising
                                                                 │  advertiser types change request
                                                                 ▼
                                                             staff_final
                                                                 │  Slack: revision note  [Edit & approve]
                                                                 └─(staff Approve)─► EXPORTED → AC draft + Slack "Ready to schedule"
```

Drafts live in **Netlify Blobs** (built into your Netlify account) until export —
never in ActiveCampaign until the end.

## Pages

- `index.html` — advertiser form (**New submission** tab) + **Open a draft**
  tab for staff (autocomplete by business name → edit). Also opens in edit mode
  from `?edit=<id>` links in Slack.
- `review.html?id=<id>&role=staff|client|view` — the approval screens:
  - `role=staff` — live preview + **Edit** + **Approve** (needs staff code).
  - `role=client` — live preview + **Approve** / **Request changes** (link + token).
  - `role=view` — read-only preview (the Slack "Preview" button).
- `builder.js` — shared preview renderer (front end).
- `master-template.html` — paste-ready HTML for the master AC campaign.

## Functions (`netlify/functions/`)

- `submit.js` — advertiser submission → stores draft (`staff_review`) + Slack.
- `draft.js` — read / list-active / save-edits.
- `action.js` — workflow transitions + ActiveCampaign export on final approval.
- `lib.js` — shared storage, sanitized email assembly, AC export, Slack.

## Environment variables (Netlify → Site configuration → Environment)

| Variable | Required | Value |
|---|---|---|
| `AC_BASE_URL` | yes | `https://youraccount.api-us1.com` (no trailing slash) |
| `AC_API_KEY` | yes | ActiveCampaign API key |
| `AC_MASTER_CAMPAIGN_ID` | yes | ID of the master draft campaign |
| `CLIENT_ACCESS_CODE` | yes | code advertisers use to submit |
| `STAFF_CODE` | yes | code staff use to edit/approve |
| `SLACK_WEBHOOK_URL` | recommended | Slack Incoming Webhook for the review channel |
| `BLOBS_SITE_ID` | yes* | Netlify Site ID (Site configuration → General → Site ID) |
| `BLOBS_TOKEN` | yes* | Netlify personal access token (User settings → Applications) |
| `GOOGLE_SHEET_CSV_URL` | optional | published-CSV link; adds send date to the first Slack notice |

\* `BLOBS_SITE_ID` / `BLOBS_TOKEN` configure draft storage (Netlify Blobs)
explicitly. Required whenever automatic Blobs configuration isn't available to
the functions (which is the case here). Without them, submissions fail with
"Netlify Blobs not configured."

If `SLACK_WEBHOOK_URL` is unset the workflow still works — you just won't get
notifications (staff would open `review.html` links directly).

## Notes on the approval buttons

Slack buttons are **link buttons** — they open the relevant portal page, where
the actual Approve/Edit/Revise happens. This keeps setup to a single webhook URL
(no Slack app / interactivity server) and means staff are always looking at the
live draft when they approve. Client approve/revise links carry a per-draft
token; staff actions require the staff code.

## Security

- ActiveCampaign key and both codes live only in Netlify env vars.
- All email HTML is rebuilt and sanitized server-side (URLs must be http/https,
  colors validated, text escaped) — client input can't inject scripts.
- Client approval links use an unguessable per-draft token; staff editing/approval
  requires `STAFF_CODE`.

## Local tests (not deployed)

`node test-workflow.js` — full workflow + export, with Blobs/AC/Slack mocked.
