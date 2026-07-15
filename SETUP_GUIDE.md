# Setup Guide — Ad Content Portal

Step-by-step deployment: ActiveCampaign → Cloudinary → GitHub/terminal → Netlify → test.

**Shortcut:** GitHub and the terminal are optional. Netlify accepts drag-and-drop
of this folder (Phase 4, Option B). GitHub just makes future updates easier.

## Phase 0 — Project folder

Save the whole `ad-content-portal` folder somewhere memorable, e.g.
`~/Projects/ad-content-portal`. Keep the structure intact.

## Phase 1 — ActiveCampaign (master campaign)

1. Campaigns → Create a campaign. Name: `MASTER — Ad Template (DO NOT SEND)`.
   Type: Standard.
2. Choose the **Custom HTML** design option (not the drag-and-drop builder —
   the builder overwrites API edits).
3. Paste in the entire contents of **`master-template.html`** from this folder.
   It's already matched to Block Club's production ad emails and contains the
   markers and tokens the portal fills in:
   `<!-- AD_CONTENT_START/END -->`, `%%CLIENT_NAME%%`, `%%BANNER_COLOR%%`,
   `%%BANNER_LINK%%`. Don't remove these.
4. Save until it's a complete draft (pick your main list when asked — this
   campaign is never sent).
5. Campaign ID = the number in the browser URL when the campaign is open
   (`.../campaign/123/...` → `123`).
6. Settings (gear) → Developer → copy the API **URL** and **Key**.

## Phase 2 — Cloudinary (image hosting)

1. Free account at cloudinary.com. Note your **Cloud name** from the Dashboard.
2. Gear → Upload → Upload presets → Add upload preset → **Signing mode:
   Unsigned** → save. Note the preset name.
3. In `index.html`, find the `CONFIG` block and replace:

   ```js
   CLOUDINARY_CLOUD_NAME: "YOUR_CLOUD_NAME",
   CLOUDINARY_UPLOAD_PRESET: "YOUR_UNSIGNED_PRESET",
   ```

## Phase 3 — GitHub + terminal (optional)

1. github.com → **+** → New repository → `ad-content-portal` → **Private** →
   no README → Create.
2. Personal Access Token: Settings → Developer settings → Personal access
   tokens → Tokens (classic) → Generate new token → check **repo** scope →
   copy the token.
3. Terminal (one line at a time; replace path and username):

   ```bash
   git --version   # install command line tools if macOS prompts
   cd ~/Projects/ad-content-portal
   git init
   git add .
   git commit -m "Ad content portal"
   git branch -M main
   git remote add origin https://github.com/YOUR-USERNAME/ad-content-portal.git
   git push -u origin main
   ```

4. When prompted: username = GitHub username, password = **the token**
   (not your GitHub password). Pasting shows nothing — press Enter.

## Phase 4 — Netlify

1. netlify.com → Sign up with GitHub.
2. Option A: Add new site → Import an existing project → GitHub → select the
   repo → Deploy (leave build settings as-is; `netlify.toml` handles the rest).
   Option B (no GitHub): drag the folder onto `app.netlify.com/drop`.
3. Site configuration → Environment variables → add:

   | Key | Value |
   |---|---|
   | `AC_BASE_URL` | e.g. `https://youraccount.api-us1.com` (no trailing slash) |
   | `AC_API_KEY` | ActiveCampaign API key |
   | `AC_MASTER_CAMPAIGN_ID` | campaign ID from Phase 1 |
   | `CLIENT_ACCESS_CODE` | any code you invent; give to advertisers |

4. Deploys → Trigger deploy → Deploy site (env vars need a redeploy).
5. Optional: Domain management → change site name for a friendlier URL.

## Phase 5 — Test

1. Open the site, submit a dummy ad with your access code.
2. ActiveCampaign → Campaigns → open `AD: <business> (<date>)` →
   **Test & Preview** (don't open the copy in the visual editor).
3. Errors on submit name the cause: bad access code, missing template markers,
   wrong campaign ID, missing env var.

## Updating later

GitHub route: edit files, then `git add . && git commit -m "update" && git push`
— Netlify auto-redeploys. Drag-and-drop route: drag the updated folder onto the
site's Deploys page.
