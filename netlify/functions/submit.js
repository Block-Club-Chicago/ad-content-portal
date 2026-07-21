/* Advertiser submission. Creates a stored draft in state `staff_review`
 * (nothing goes to ActiveCampaign yet) and posts the opening Slack notice. */
const L = require("./lib");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return L.json(405, { error: "Method not allowed" });

  const env = process.env;
  for (const k of ["CLIENT_ACCESS_CODE"])
    if (!env[k]) return L.json(500, { error: `Server not configured (${k} missing)` });

  let p;
  try { p = JSON.parse(event.body || "{}"); } catch { return L.json(400, { error: "Invalid JSON" }); }

  if ((p.accessCode || "") !== env.CLIENT_ACCESS_CODE)
    return L.json(403, { error: "Invalid access code" });

  const clean = L.sanitizeDraftInput(p);
  const missing = [];
  if (!clean.businessName) missing.push("business name");
  if (!clean.subject) missing.push("subject line");
  if (!clean.bannerLink) missing.push("a valid destination link (must start with http:// or https://)");
  if (!clean.blocks.length) missing.push("at least one content block");
  if (missing.length)
    return L.json(400, { error: "Please provide: " + missing.join(", ") + "." });

  const now = new Date().toISOString();
  const draft = {
    id: L.genId(),
    token: L.genToken(),
    status: "staff_review",
    revisionNote: "",
    createdAt: now,
    ...clean,
  };

  try {
    await L.saveDraft(draft);
  } catch (err) {
    console.error("saveDraft failed:", err.message);
    return L.json(500, { error: "Couldn't save the draft (storage): " + err.message });
  }

  // Slack + sheet lookup are best-effort; never fail the submission on them.
  try {
    const base = L.baseUrl(event);
    const sendDate = await L.lookupSendDate(env, draft.businessName);
    const dateLine = sendDate ? `\n:calendar: Scheduled send: *${sendDate}*` : "";
    await L.slack(env,
      `:inbox_tray: *Content draft received for ${draft.businessName}.*${dateLine}\nReview it, then approve or edit before anything goes to ActiveCampaign.`,
      [
        { label: "Review & approve", url: `${base}/review.html?id=${draft.id}&role=staff`, style: "primary" },
        { label: "Edit draft", url: `${base}/index.html?edit=${draft.id}` },
        { label: "Preview", url: `${base}/review.html?id=${draft.id}&role=view` },
      ]);
  } catch (err) {
    console.error("Slack notify failed (submission still saved):", err.message);
  }

  return L.json(200, { ok: true, id: draft.id });
};
