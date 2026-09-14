/* Scheduled daily cleanup of Cloudinary images to stay under storage limits.
 *
 * Policy (Balanced):
 *   - Abandoned drafts (never finalized) older than CLEANUP_ABANDONED_DAYS (30):
 *       delete their Cloudinary images AND remove the draft record.
 *   - Finalized drafts older than CLEANUP_FINALIZED_DAYS (90):
 *       delete their Cloudinary images and mark the draft imagesPurged
 *       (record kept for history; the sent email's web/archive view may then
 *        show broken images, which is acceptable for 90+ day-old promos).
 *
 * Requires env vars: CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET.
 * Only images hosted on YOUR Cloudinary cloud are deleted — client website links
 * and AC-hosted template images are never touched.
 */
const L = require("./lib");

// Load Netlify's schedule() helper if present; fall back to a passthrough so
// this file can be required in local tests without the package installed.
let schedule;
try { ({ schedule } = require("@netlify/functions")); }
catch { schedule = (_spec, handler) => handler; }

const DAY = 86400000;

function publicIdFromUrl(u) {
  const m = /\/upload\/(?:v\d+\/)?(.+?)(?:\.[a-z0-9]+)?(?:[?#]|$)/i.exec(String(u || ""));
  return m ? m[1] : null;
}

// Cloudinary public_ids for a draft's own uploads (logo + image blocks), limited
// to our cloud so external/client URLs are never deleted.
function cloudinaryPublicIds(draft, cloud) {
  const urls = [];
  if (draft.logoUrl) urls.push(draft.logoUrl);
  for (const b of (draft.blocks || [])) if (b.type === "image" && b.data && b.data.url) urls.push(b.data.url);
  const host = `res.cloudinary.com/${cloud}/`;
  return urls.filter((u) => String(u).includes(host)).map(publicIdFromUrl).filter(Boolean);
}

async function cloudinaryDelete(env, ids) {
  if (!ids.length) return 0;
  const auth = "Basic " + Buffer.from(`${env.CLOUDINARY_API_KEY}:${env.CLOUDINARY_API_SECRET}`).toString("base64");
  let removed = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const qs = batch.map((id) => `public_ids[]=${encodeURIComponent(id)}`).join("&");
    const url = `https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/resources/image/upload?${qs}`;
    const r = await fetch(url, { method: "DELETE", headers: { Authorization: auth } });
    if (!r.ok) { console.error("Cloudinary delete failed:", r.status, (await r.text().catch(() => "")).slice(0, 200)); continue; }
    removed += batch.length;
  }
  return removed;
}

async function runCleanup(env) {
  for (const k of ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"])
    if (!env[k]) { console.error(`Cleanup skipped: ${k} not set`); return { skipped: true }; }

  const abandonedDays = Number(env.CLEANUP_ABANDONED_DAYS || 30);
  const finalizedDays = Number(env.CLEANUP_FINALIZED_DAYS || 90);
  const cloud = env.CLOUDINARY_CLOUD_NAME;
  const now = Date.now();

  const idx = await L.listAllIndex();
  let deletedDrafts = 0, purgedDrafts = 0, imagesRemoved = 0;

  for (const e of idx) {
    const t = Date.parse(e.createdAt || e.updatedAt || "") || 0;
    const ageDays = (now - t) / DAY;

    if (e.status !== "exported") {
      if (ageDays >= abandonedDays) {
        const d = await L.loadDraft(e.id);
        if (d) imagesRemoved += await cloudinaryDelete(env, cloudinaryPublicIds(d, cloud));
        await L.deleteDraft(e.id);
        deletedDrafts++;
      }
    } else if (!e.imagesPurged) {
      if (ageDays >= finalizedDays) {
        const d = await L.loadDraft(e.id);
        if (d) imagesRemoved += await cloudinaryDelete(env, cloudinaryPublicIds(d, cloud));
        await L.markImagesPurged(e.id);
        purgedDrafts++;
      }
    }
  }

  const summary = { deletedDrafts, purgedDrafts, imagesRemoved };
  console.log("Cleanup complete:", JSON.stringify(summary));
  return summary;
}

exports.runCleanup = runCleanup;               // exported for tests / manual use
exports.handler = schedule("@daily", async () => {
  await runCleanup(process.env);
  return { statusCode: 200 };
});
