/* Workflow transitions. POST /action { id, action, staff|token, note }
 *
 *   staff_approve   (staff): staff_review -> client_review
 *                            staff_final  -> exported (finished & ready to schedule)
 *   client_approve  (token): client_review -> exported
 *   client_revise   (token): client_review -> revising
 *   client_submit_edits (token): client_review -> staff_final (client edited directly)
 *   submit_revision (token): revising      -> staff_final (stores note)
 *
 * "Finalizing" no longer pushes to ActiveCampaign (AC's API can't attach a list
 * on this account). Instead it marks the draft ready and posts a link to the
 * finished-email page, where staff copy the HTML and paste it into a duplicate
 * of the master campaign in AC.
 */
const L = require("./lib");

async function finalize(env, d, base) {
  d.status = "exported"; // terminal: finished & ready to schedule
  d.finalizedAt = new Date().toISOString();
  await L.saveDraft(d);
  await L.slack(env,
    `:white_check_mark: *${d.businessName} — Ready to schedule.* The finished email is ready. Open it, copy the HTML, then in ActiveCampaign duplicate the master ad campaign, paste the HTML into the copy, set the Promotions list, and schedule.`,
    [{ label: "Open finished email", url: `${base}/.netlify/functions/draft?finalpage=1&id=${d.id}&token=${d.token}`, style: "primary" }]);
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
        if (d.status === "staff_final") { await finalize(env, d, base); return L.json(200, { ok: true, status: "exported" }); }
        return L.json(409, { error: `Cannot approve from state ${d.status}` });
      }

      case "client_approve": {
        if (!isToken) return L.json(403, { error: "Invalid link" });
        if (d.status !== "client_review") return L.json(409, { error: `Cannot approve from state ${d.status}` });
        await finalize(env, d, base);
        return L.json(200, { ok: true, status: "exported" });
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
          `:pencil2: *${d.businessName}* — the client edited their draft directly. Review the changes and approve to finalize.`,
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
          `:pencil2: *${d.businessName}* — client requested revisions:\n>${(d.revisionNote || "(no details)").replace(/\n/g, "\n>")}\n\nMake the edits, then approve to finalize.`,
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
