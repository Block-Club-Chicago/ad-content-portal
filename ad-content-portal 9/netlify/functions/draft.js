/* Draft read / list / update — used by the review pages and the editor tab.
 *
 *   GET  /draft?id=<id>&role=view                    -> public read (preview only)
 *   GET  /draft?id=<id>&token=<t>                     -> read (client/submitter link)
 *   GET  /draft?id=<id>&staff=<STAFF_CODE>            -> read (staff)
 *   GET  /draft?list=active&staff=<STAFF_CODE>        -> autocomplete list of active drafts
 *   POST /draft  { id, staff|token, ...draftFields }  -> save edits (staff or submitter link)
 *
 * Editing is allowed only while the draft is still in a staff-editable state.
 */
const L = require("./lib");

// Which states each role may save edits in:
//  - staff edit during their review windows
//  - a client (token holder) edits their own draft while it's with them for approval
const EDITABLE_BY = { staff: ["staff_review", "staff_final"], token: ["client_review"] };

function authOK(env, d, q) {
  if (q.staff && env.STAFF_CODE && q.staff === env.STAFF_CODE) return "staff";
  if (q.token && d && q.token === d.token) return "token";
  return null;
}

exports.handler = async (event) => {
  try {
    return await route(event);
  } catch (err) {
    console.error("draft function error:", err.message);
    return L.json(500, { error: err.message });
  }
};

async function route(event) {
  const env = process.env;
  const q = event.queryStringParameters || {};

  // ---- list active drafts (staff autocomplete) ----
  if (event.httpMethod === "GET" && q.list) {
    if (!env.STAFF_CODE || q.staff !== env.STAFF_CODE) return L.json(403, { error: "Staff code required" });
    const items = await L.listActive();
    return L.json(200, { items });
  }

  // ---- read one draft ----
  if (event.httpMethod === "GET") {
    const d = await L.loadDraft(q.id);
    if (!d) return L.json(404, { error: "Draft not found" });
    // role=view returns preview-safe fields to anyone with the id (used by Slack "Preview")
    if (q.role === "view" || authOK(env, d, q)) {
      return L.json(200, {
        draft: {
          id: d.id, businessName: d.businessName, subject: d.subject,
          accentColor: d.accentColor, bannerLink: d.bannerLink, logoUrl: d.logoUrl,
          blocks: d.blocks, status: d.status, revisionNote: d.revisionNote,
        },
      });
    }
    return L.json(403, { error: "Not authorized" });
  }

  // ---- update (save edits) ----
  if (event.httpMethod === "POST") {
    let p; try { p = JSON.parse(event.body || "{}"); } catch { return L.json(400, { error: "Invalid JSON" }); }
    const d = await L.loadDraft(p.id);
    if (!d) return L.json(404, { error: "Draft not found" });
    const role = authOK(env, d, p);
    if (!role) return L.json(403, { error: "Not authorized to edit" });
    if (!(EDITABLE_BY[role] || []).includes(d.status))
      return L.json(409, { error: `Draft can't be edited in its current state (${d.status})` });

    const clean = L.sanitizeDraftInput(p);
    if (!clean.businessName || !clean.subject || !clean.bannerLink || !clean.blocks.length)
      return L.json(400, { error: "Missing required fields" });

    Object.assign(d, clean); // keep id, token, status, timestamps, revisionNote
    await L.saveDraft(d);
    return L.json(200, { ok: true, id: d.id });
  }

  return L.json(405, { error: "Method not allowed" });
};
