/* Workflow transitions. POST /action { id, action, staff|token, note }
 *
 * New order — client reviews first, then staff:
 *   client_approve            (token): client_review  -> staff_review
 *   client_request_revisions  (token): client_review  -> staff_revising (stores note)
 *   staff_submit_revision     (staff): staff_revising  -> staff_review (edits made, needs review)
 *   staff_approve             (staff): staff_review    -> exported (finished & ready)
 *
 * Finalizing marks the draft ready and posts a link to the finished-email page,
 * where staff copy the HTML and paste it into a duplicate of the master campaign
 * in ActiveCampaign. No AC API calls (that account blocks v1 writes).
 */
const L = require("./lib");

async function finalize(env, d, base) {
  d.status = "exported"; // terminal: finished & ready to schedule
  d.finalizedAt = new Date().toISOString();
  await L.saveDraft(d);
  const dateStr = L.formatSendDate(d.sendDate);
  const dateLine = dateStr ? ` Scheduled send: *${dateStr}*.` : " No send date set yet.";
  await L.slack(env,
    `:white_check_mark: *${d.businessName} — Finalized & ready for ActiveCampaign scheduling.*${dateLine}\nOpen the finished email, copy the HTML, then duplicate the master campaign in AC, paste, and schedule.`,
    [{ label: "Open finished email", url: `${base}/.netlify/functions/draft?finalpage=1&id=${d.id}&token=${d.token}`, style: "primary" }]);
}

// Links posted to Slack for the staff review/edit step (both client outcomes).
function staffLinks(base, d) {
  return [
    { label: "Review & edit", url: `${base}/index.html?edit=${d.id}`, style: "primary" },
    { label: "Preview", url: `${base}/review.html?id=${d.id}&role=view` },
  ];
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return L.json(405, { error: "Method not allowed" });
  const env = process.env;

  let p; try { p = JSON.parse(event.body || "{}"); } catch { return L.json(400, { error: "Invalid JSON" }); }
  const d = await L.loadDraft(p.id);
  if (!d) return L.json(404, { error: "Draft not found" });

  const isStaff = true; // staff password protection removed — staff actions are open
  const isToken = p.token && p.token === d.token;
  const base = L.baseUrl(event);

  try {
    switch (p.action) {
      case "client_approve": {
        if (!isToken) return L.json(403, { error: "Invalid link" });
        if (d.status !== "client_review") return L.json(409, { error: `Cannot approve from state ${d.status}` });
        d.status = "staff_review";
        await L.saveDraft(d);
        await L.slack(env,
          `:mag: *${d.businessName}* — approved by the client, ready for staff review <!here>. If you didn't create this email, you can review and edit, then approve to finalize.`,
          staffLinks(base, d));
        return L.json(200, { ok: true, status: d.status });
      }

      case "client_request_revisions": {
        if (!isToken) return L.json(403, { error: "Invalid link" });
        if (d.status !== "client_review") return L.json(409, { error: `Cannot request revisions from state ${d.status}` });
        d.revisionNote = String(p.note || "").trim().slice(0, 4000);
        d.status = "staff_revising";
        await L.saveDraft(d);
        await L.slack(env,
          `:pencil2: *${d.businessName}* — the client requested revisions:\n>${(d.revisionNote || "(no details given)").replace(/\n/g, "\n>")}\n\nMake the changes, then submit for staff review.`,
          staffLinks(base, d));
        return L.json(200, { ok: true, status: d.status });
      }

      case "staff_submit_revision": {
        if (!isStaff) return L.json(403, { error: "Staff code required" });
        if (d.status !== "staff_revising") return L.json(409, { error: `Cannot submit revision from state ${d.status}` });
        d.status = "staff_review";
        await L.saveDraft(d);
        await L.slack(env,
          `:eyes: *${d.businessName}* — revisions made, ready for staff review. Review and edit if needed, then approve to finalize.`,
          staffLinks(base, d));
        return L.json(200, { ok: true, status: d.status });
      }

      case "staff_approve": {
        if (!isStaff) return L.json(403, { error: "Staff code required" });
        // Allow from final review, or re-finalizing an already-finished email.
        if (d.status !== "staff_review" && d.status !== "exported") return L.json(409, { error: `Cannot finalize from state ${d.status}` });
        await finalize(env, d, base);
        return L.json(200, { ok: true, status: "exported" });
      }

      case "return_to_client": {
        if (!isStaff) return L.json(403, { error: "Staff code required" });
        // Bounce back to the client for another approval round (any staff/finished state).
        if (!["staff_revising", "staff_review", "exported"].includes(d.status))
          return L.json(409, { error: `Cannot send to client from state ${d.status}` });
        d.status = "client_review";
        await L.saveDraft(d);
        await L.slack(env,
          `:arrow_left: *${d.businessName}* — sent back to the client for approval. Share this link with them:`,
          [
            { label: "Open client approval", url: `${base}/review.html?id=${d.id}&role=client&token=${d.token}` },
            { label: "Preview", url: `${base}/review.html?id=${d.id}&role=view` },
          ]);
        return L.json(200, { ok: true, status: d.status });
      }

      default:
        return L.json(400, { error: "Unknown action" });
    }
  } catch (err) {
    console.error("Action failed:", p.action, d.id, err.message);
    return L.json(502, { error: err.message });
  }
};
