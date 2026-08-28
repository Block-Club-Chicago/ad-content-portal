/* Draft read / list / update, plus the "finished email" page for staff.
 *
 *   GET  /draft?finalpage=1&id=<id>&token=<t>  -> HTML page: preview + Copy HTML (staff paste helper)
 *   GET  /draft?id=<id>&role=view              -> public read (preview only)
 *   GET  /draft?id=<id>&token=<t>              -> read (client/submitter link)
 *   GET  /draft?id=<id>&staff=<STAFF_CODE>     -> read (staff)
 *   GET  /draft?list=active&staff=<STAFF_CODE> -> autocomplete list of active drafts
 *   POST /draft { id, staff|token, ...fields } -> save edits
 */
const L = require("./lib");

// Staff can edit while revising, during final review, and even after it's been
// finalized (to update a finished email). Clients don't edit drafts directly.
const EDITABLE_BY = { staff: ["staff_revising", "staff_review", "exported"], token: [] };

function authOK(env, d, q) {
  // Staff password protection removed: a valid client token is "token",
  // everyone else is treated as staff (open access).
  if (q.token && d && q.token === d.token) return "token";
  return "staff";
}
function escHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

exports.handler = async (event) => {
  try { return await route(event); }
  catch (err) { console.error("draft function error:", err.message); return L.json(500, { error: err.message }); }
};

async function route(event) {
  const env = process.env;
  const q = event.queryStringParameters || {};

  // ---- finished-email page (staff copy/paste helper) ----
  if (event.httpMethod === "GET" && q.finalpage) {
    const htmlResp = (code, body) => ({ statusCode: code, headers: { "Content-Type": "text/html; charset=utf-8" }, body });
    const d = await L.loadDraft(q.id);
    if (!d) return htmlResp(404, "<p>Draft not found.</p>");
    if (!authOK(env, d, q)) return htmlResp(403, "<p>Not authorized.</p>");
    let email;
    try { email = await L.assembleEmail(d); }
    catch (e) { return htmlResp(500, "<p>Could not assemble the email: " + escHtml(e.message) + "</p>"); }
    return htmlResp(200, finalPage(d, email));
  }

  // ---- list drafts for the Revisions picker (recent first, all statuses) ----
  if (event.httpMethod === "GET" && q.list) {
    return L.json(200, { items: await L.listRecent(50) });
  }

  // ---- read one draft ----
  if (event.httpMethod === "GET") {
    const d = await L.loadDraft(q.id);
    if (!d) return L.json(404, { error: "Draft not found" });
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
    Object.assign(d, clean);
    await L.saveDraft(d);
    return L.json(200, { ok: true, id: d.id });
  }

  return L.json(405, { error: "Method not allowed" });
}

/* Self-contained HTML page: copyable campaign name + subject, then preview +
 * Copy HTML + Download. The all-caps labels are not part of the copied value. */
function finalPage(d, email) {
  const nameSafe = (d.businessName || "ad").replace(/[^a-z0-9]+/gi, "_");
  const dateStr = L.formatSendDate(d.sendDate);
  const campaignName = `Promo Email ${d.businessName || ""}${dateStr ? " " + dateStr : ""}`.trim();
  const subjectLine = L.titleCase(d.subject || "");
  const previewText = `A message for Block Club readers from ${d.businessName || ""}`.trim();
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Finished email — ${escHtml(d.businessName)}</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;margin:0;background:#f6f7f9;color:#1a1a2e}
.wrap{max-width:680px;margin:0 auto;padding:24px}
h1{font-size:20px;margin:0 0 4px}.sub{color:#6b7280;font-size:14px;margin:0 0 16px}
.fields{margin-bottom:16px}
.field{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:10px 14px;margin-bottom:10px}
.flabel{font-size:11px;font-weight:700;letter-spacing:.05em;color:#6b7280;margin-bottom:4px}
.frow{display:flex;align-items:center;gap:10px}
.fval{flex:1;font-size:15px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-word}
.copybtn{background:#0f6b4f;color:#fff;border:none;border-radius:7px;padding:7px 12px;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap}
.copybtn.sec{background:#fff;color:#1a1a2e;border:1px solid #e5e7eb}
.steps{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:14px 16px;font-size:14px;line-height:1.55;margin-bottom:16px}
.steps ol{margin:6px 0 0;padding-left:20px}
.btns{display:flex;gap:10px;align-items:center;margin-bottom:16px}
button.big{background:#0f6b4f;color:#fff;border:none;border-radius:8px;padding:11px 18px;font-size:15px;font-weight:600;cursor:pointer}
button.big.sec{background:#fff;color:#1a1a2e;border:1px solid #e5e7eb}
#msg{color:#065f46;font-size:14px}
iframe{width:100%;height:64vh;border:1px solid #e5e7eb;border-radius:10px;background:#fff}
#src{position:absolute;left:-9999px;top:-9999px}
</style></head>
<body><div class="wrap">
<h1>Finished email — ${escHtml(d.businessName)}</h1>
<p class="sub">Approved and ready to schedule.</p>

<div class="fields">
  <div class="field"><div class="flabel">CAMPAIGN NAME</div>
    <div class="frow"><span class="fval" id="f_camp">${escHtml(campaignName)}</span><button class="copybtn" onclick="copyField('f_camp',this)">Copy</button></div></div>
  <div class="field"><div class="flabel">SUBJECT LINE</div>
    <div class="frow"><span class="fval" id="f_subj">${escHtml(subjectLine)}</span><button class="copybtn" onclick="copyField('f_subj',this)">Copy</button></div></div>
  <div class="field"><div class="flabel">PREVIEW TEXT</div>
    <div class="frow"><span class="fval" id="f_prev">${escHtml(previewText)}</span><button class="copybtn" onclick="copyField('f_prev',this)">Copy</button></div></div>
</div>

<div class="steps"><b>To schedule in ActiveCampaign (build a new campaign from scratch):</b>
<ol>
<li>In ActiveCampaign: <b>Campaigns → Create a campaign</b>. Paste the <b>Campaign Name</b> above; choose type <b>Standard</b>.</li>
<li>Pick the <b>Promotions</b> list, then continue.</li>
<li>For the design, choose <b>Start from scratch → Custom HTML</b> (do not duplicate an existing campaign).</li>
<li>Click <b>Copy HTML</b> below, then paste it into the Custom HTML editor.</li>
<li>Set the <b>Subject Line</b> and <b>Preview Text</b> above (copy each), confirm the sender, then schedule or send.</li>
</ol></div>
<div class="btns"><button class="big" onclick="copyHtml()">Copy HTML</button><button class="big sec" onclick="dl()">Download .html</button><span id="msg"></span></div>
<iframe id="pv" title="Preview"></iframe>
<textarea id="src">${escHtml(email)}</textarea>
<script>
var src=document.getElementById('src').value;
var doc=document.getElementById('pv').contentDocument;doc.open();doc.write(src);doc.close();
function flash(el,txt){var o=el.textContent;el.textContent=txt;setTimeout(function(){el.textContent=o;},1400);}
function copyField(id,btn){var v=document.getElementById(id).textContent;navigator.clipboard.writeText(v).then(function(){flash(btn,'Copied!');},function(){var r=document.createRange();r.selectNode(document.getElementById(id));var s=getSelection();s.removeAllRanges();s.addRange(r);flash(btn,'Selected');});}
function copyHtml(){navigator.clipboard.writeText(src).then(function(){document.getElementById('msg').textContent='Copied to clipboard!';},function(){var t=document.getElementById('src');t.style.position='static';t.style.left='0';t.focus();t.select();document.getElementById('msg').textContent='Selected — press Cmd/Ctrl+C to copy.';});}
function dl(){var b=new Blob([src],{type:'text/html'});var a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='${nameSafe}.html';a.click();}
</script>
</div></body></html>`;
}
