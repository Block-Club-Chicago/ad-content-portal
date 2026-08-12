/* Advertiser submission. Creates a stored draft in state `client_review`
 * (client reviews first) and posts the opening Slack notice with the client link. */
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
    status: "client_review",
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

  const base = L.baseUrl(event);
  const clientUrl = `${base}/review.html?id=${draft.id}&role=client&token=${draft.token}`;

  // Slack is best-effort; never fail the submission on it.
  try {
    const dateStr = L.formatSendDate(draft.sendDate);
    const dateLine = dateStr ? `\n:calendar: Target send: *${dateStr}*` : "";
    await L.slack(env,
      `:inbox_tray: *New ad submitted for ${draft.businessName}* — ready for client approval.${dateLine}\nSend the advertiser this link to review and approve (or request changes):`,
      [
        { label: "Open client approval", url: clientUrl, style: "primary" },
        { label: "Preview", url: `${base}/review.html?id=${draft.id}&role=view` },
      ]);
  } catch (err) {
    console.error("Slack notify failed (submission still saved):", err.message);
  }

  // Return the client link so the submitter can review/approve right away.
  return L.json(200, { ok: true, id: draft.id, clientUrl });
};
