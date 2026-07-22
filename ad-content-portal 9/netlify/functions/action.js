/* Workflow transitions. POST /action { id, action, staff|token, note }
 *
 *   action "staff_approve"  (staff): staff_review -> client_review
 *                                    staff_final  -> exported (+ AC draft)
 *   action "client_approve"     (token): client_review -> exported (+ AC draft)
 *   action "client_revise"      (token): client_review -> revising
 *   action "submit_revision"    (token): revising      -> staff_final (stores note)
 *   action "client_submit_edits"(token): client_review -> staff_final (client edited it directly)
 *
 * ActiveCampaign export happens only on the two transitions into `exported`.
 */
const L = require("./lib");

function needAC(env) {
  for (const k of ["AC_BASE_URL", "AC_API_KEY", "AC_MASTER_CAMPAIGN_ID"])
    if (!env[k]) return `Server not configured for export (${k} missing)`;
  return null;
}

async function finalize(env, d, base) {
  const acErr = needAC(env);
  if (acErr) throw new Error(acErr);
  const campaignId = await L.exportToAC(env, d);
  d.status = "exported";
  d.campaignId = campaignId;
  await L.saveDraft(d);
  await L.slack(env,
    `:white_check_mark: *${d.businessName} — Ready to schedule.* Draft created in ActiveCampaign (campaign ${campaignId}). Assign a list, pick a send time, and send.`);
  return campaignId;
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return L.json(405, { error: "Method not allowed" });
  const env = process.env;

  let p; try { p = JSON.parse(event.body || "{}"); } catch { return L.json(400, { error: "Invalid JSON" }); }
  const d = await L.loadDraft(p.id);
  if (!d) return L.json(404, { error: "Draft not found" });

  const isStaff = p.staff && env.STAFF_CODE && p.staff === env.STAFF_CODE;
  const isToken = p.token && p.token === d.token;
  const base = L.baseUrl(event);

  try {
    switch (p.action) {
      case "staff_approve": {
        if (!isStaff) return L.json(403, { error: "Staff code required" });
        if (d.status === "staff_review") {
          d.status = "client_review";
          await L.saveDraft(d);
          await L.slack(env,
            `:eyes: *${d.businessName}* — approved by staff, ready for client approval. Send the client this link:`,
            [
              { label: "Open client approval", url: `${base}/review.html?id=${d.id}&role=client&token=${d.token}`, style: "primary" },
              { label: "Preview", url: `${base}/review.html?id=${d.id}&role=view` },
            ]);
          return L.json(200, { ok: true, status: d.status });
        }
        if (d.status === "staff_final") {
          const campaignId = await finalize(env, d, base);
          return L.json(200, { ok: true, status: "exported", campaignId });
        }
        return L.json(409, { error: `Cannot approve from state ${d.status}` });
      }

      case "client_approve": {
        if (!isToken) return L.json(403, { error: "Invalid link" });
        if (d.status !== "client_review") return L.json(409, { error: `Cannot approve from state ${d.status}` });
        const campaignId = await finalize(env, d, base);
        return L.json(200, { ok: true, status: "exported", campaignId });
      }

      case "client_revise": {
        if (!isToken) return L.json(403, { error: "Invalid link" });
        if (d.status !== "client_review") return L.json(409, { error: `Cannot revise from state ${d.status}` });
        d.status = "revising";
        await L.saveDraft(d);
        return L.json(200, { ok: true, status: d.status });
      }

      case "client_submit_edits": {
        if (!isToken) return L.json(403, { error: "Invalid link" });
        if (d.status !== "client_review") return L.json(409, { error: `Cannot submit edits from state ${d.status}` });
        d.status = "staff_final";
        await L.saveDraft(d);
        await L.slack(env,
          `:pencil2: *${d.businessName}* — the client edited their draft directly. Review the changes and approve to send it to ActiveCampaign.`,
          [
            { label: "Review & approve", url: `${base}/review.html?id=${d.id}&role=staff`, style: "primary" },
            { label: "Preview", url: `${base}/review.html?id=${d.id}&role=view` },
          ]);
        return L.json(200, { ok: true, status: d.status });
      }

      case "submit_revision": {
        if (!isToken) return L.json(403, { error: "Invalid link" });
        if (d.status !== "revising") return L.json(409, { error: `No revision expected in state ${d.status}` });
        d.revisionNote = String(p.note || "").trim().slice(0, 4000);
        d.status = "staff_final";
        await L.saveDraft(d);
        await L.slack(env,
          `:pencil2: *${d.businessName}* — client requested revisions:\n>${(d.revisionNote || "(no details)").replace(/\n/g, "\n>")}\n\nMake the edits, then approve to send it to ActiveCampaign.`,
          [
            { label: "Edit & approve", url: `${base}/review.html?id=${d.id}&role=staff`, style: "primary" },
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
