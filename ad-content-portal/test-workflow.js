// End-to-end workflow test — not deployed. Run: node test-workflow.js
// Mocks Netlify Blobs (in-memory), ActiveCampaign, and Slack.
const fs = require("fs");
const path = require("path");

// --- in-memory blob store, matches the subset of @netlify/blobs we use ---
const mem = new Map();
globalThis.__TEST_STORE = {
  async setJSON(k, v) { mem.set(k, JSON.stringify(v)); },
  async get(k, opts) { const raw = mem.get(k); if (raw == null) return null; return opts && opts.type === "json" ? JSON.parse(raw) : raw; },
};

// --- mock AC + Slack via fetch ---
const templateHtml = fs.readFileSync(path.join(__dirname, "master-template.html"), "utf8");
const slackPosts = [];
let acExportCount = 0;
global.fetch = async (url, opts) => {
  const method = opts?.method || "GET";
  if (String(url).includes("hooks.slack") || String(url).includes("SLACK")) { slackPosts.push(JSON.parse(opts.body)); return { ok: true, status: 200, text: async () => "ok" }; }
  if (url.includes("/copy")) { acExportCount++; return { ok: true, status: 200, text: async () => JSON.stringify({ newCampaignId: 900 + acExportCount }) }; }
  if (url.includes("campaignMessages")) return { ok: true, status: 200, text: async () => JSON.stringify({ campaignMessages: [{ messageid: "56" }] }) };
  if (/messages\/56$/.test(url) && method === "GET") return { ok: true, status: 200, text: async () => JSON.stringify({ message: { html: templateHtml } }) };
  if (/messages\/56$/.test(url) && method === "PUT") { globalThis.__lastPut = JSON.parse(opts.body); return { ok: true, status: 200, text: async () => "{}" }; }
  if (/campaigns\/\d+$/.test(url) && method === "PUT") return { ok: true, status: 200, text: async () => "{}" };
  return { ok: true, status: 200, text: async () => "{}" };
};

process.env.CLIENT_ACCESS_CODE = "ADCODE";
process.env.STAFF_CODE = "STAFF";
process.env.SLACK_WEBHOOK_URL = "https://hooks.slack.example/x";
process.env.AC_BASE_URL = "https://x.api-us1.com";
process.env.AC_API_KEY = "k";
process.env.AC_MASTER_CAMPAIGN_ID = "1";

const submit = require("./netlify/functions/submit.js").handler;
const draftFn = require("./netlify/functions/draft.js").handler;
const action = require("./netlify/functions/action.js").handler;

const ev = (method, body, qs) => ({ httpMethod: method, body: body ? JSON.stringify(body) : undefined, queryStringParameters: qs || {}, headers: { host: "portal.test", "x-forwarded-proto": "https" } });
const results = [];
function check(name, cond) { results.push([name, !!cond]); }

const baseSubmission = {
  accessCode: "ADCODE", businessName: "Ravenswood Chamber", subject: "Beer List Is Here",
  accentColor: "#86b953", bannerLink: "https://ravenswoodchicago.org/on-tap/",
  logoUrl: "https://img.example/logo.png",
  blocks: [
    { type: "headline", data: { text: "Ravenswood On Tap" } },
    { type: "text", data: { text: "Come one, come all." } },
    { type: "button", data: { text: "Buy Tickets" } },
  ],
};

(async () => {
  // ---- Path A: submit -> staff approve -> client approve -> exported ----
  let r = await submit(ev("POST", baseSubmission));
  let j = JSON.parse(r.body);
  check("submit ok", r.statusCode === 200 && j.id);
  const idA = j.id;
  check("submit posted Slack 'received'", slackPosts.some(p => /Content draft received for Ravenswood Chamber/.test(p.text)));

  // wrong access code rejected
  const bad = await submit(ev("POST", { ...baseSubmission, accessCode: "nope" }));
  check("bad access code rejected", bad.statusCode === 403);

  // staff can list active drafts; public cannot
  const listStaff = JSON.parse((await draftFn(ev("GET", null, { list: "active", staff: "STAFF" }))).body);
  check("staff list shows the draft", listStaff.items.some(i => i.id === idA));
  check("list rejects without staff code", (await draftFn(ev("GET", null, { list: "active" }))).statusCode === 403);

  // load draft for editing (staff) and save an edit
  const loaded = JSON.parse((await draftFn(ev("GET", null, { id: idA, staff: "STAFF" }))).body).draft;
  check("staff can load draft", loaded.businessName === "Ravenswood Chamber");
  const edited = { id: idA, staff: "STAFF", ...baseSubmission, subject: "Beer List — Updated" };
  check("staff edit saves", (await draftFn(ev("POST", edited))).statusCode === 200);
  const afterEdit = JSON.parse((await draftFn(ev("GET", null, { id: idA, staff: "STAFF" }))).body).draft;
  check("edit persisted", afterEdit.subject === "Beer List — Updated");

  // fetch the draft's token (staff view of stored object via blob) for client actions
  const stored = await globalThis.__TEST_STORE.get(idA, { type: "json" });
  const tokenA = stored.token;
  check("draft has token", !!tokenA);
  check("client cannot approve while in staff_review", (await action(ev("POST", { id: idA, action: "client_approve", token: tokenA }))).statusCode === 409);

  // staff approve -> client_review
  slackPosts.length = 0;
  let a = await action(ev("POST", { id: idA, action: "staff_approve", staff: "STAFF" }));
  check("staff approve -> client_review", JSON.parse(a.body).status === "client_review");
  check("Slack 'ready for client approval'", slackPosts.some(p => /ready for client approval/.test(p.text)));
  check("no AC export yet", acExportCount === 0);
  check("staff_approve requires staff code", (await action(ev("POST", { id: idA, action: "staff_approve", staff: "wrong" }))).statusCode === 403);

  // client approve -> exported
  slackPosts.length = 0;
  a = await action(ev("POST", { id: idA, action: "client_approve", token: tokenA }));
  check("client approve -> exported", JSON.parse(a.body).status === "exported");
  check("AC export happened once", acExportCount === 1);
  check("exported email has updated subject", globalThis.__lastPut.message.subject === "Beer List — Updated");
  check("exported from-name locked", globalThis.__lastPut.message.fromname === "Block Club Partners");
  check("Slack 'Ready to schedule'", slackPosts.some(p => /Ready to schedule/.test(p.text)));
  check("draft no longer active in list", !(JSON.parse((await draftFn(ev("GET", null, { list: "active", staff: "STAFF" }))).body).items.some(i => i.id === idA)));

  // ---- Path B: submit -> staff approve -> CLIENT edits directly -> staff final approve -> exported ----
  const exportsBefore = acExportCount;
  r = await submit(ev("POST", { ...baseSubmission, businessName: "Malt Row Fest" }));
  const idB = JSON.parse(r.body).id;
  const tokenB = (await globalThis.__TEST_STORE.get(idB, { type: "json" })).token;
  await action(ev("POST", { id: idB, action: "staff_approve", staff: "STAFF" })); // -> client_review

  // client can load & edit their own draft directly while it's in client_review
  check("client (token) can load own draft", JSON.parse((await draftFn(ev("GET", null, { id: idB, token: tokenB }))).body).draft.businessName === "Malt Row Fest");
  const clientEdit = await draftFn(ev("POST", { id: idB, token: tokenB, ...baseSubmission, businessName: "Malt Row Fest", subject: "Client's own edit" }));
  check("client (token) edit saved in client_review", clientEdit.statusCode === 200);
  check("staff cannot edit during client_review", (await draftFn(ev("POST", { id: idB, staff: "STAFF", ...baseSubmission, businessName: "Malt Row Fest" }))).statusCode === 409);

  // client submits their edits -> back to staff for final approval
  slackPosts.length = 0;
  const rv = await action(ev("POST", { id: idB, action: "client_submit_edits", token: tokenB }));
  check("client_submit_edits -> staff_final", JSON.parse(rv.body).status === "staff_final");
  check("Slack: client edited directly", slackPosts.some(p => /edited their draft directly/.test(p.text)));
  check("no export yet on client edits", acExportCount === exportsBefore);

  // client cannot approve during staff_final
  check("client approve blocked in staff_final", (await action(ev("POST", { id: idB, action: "client_approve", token: tokenB }))).statusCode === 409);

  // written-note revision path still works from a fresh draft (backend compatibility)
  const rC = JSON.parse((await submit(ev("POST", { ...baseSubmission, businessName: "Note Path Co" }))).body);
  const tokenC = (await globalThis.__TEST_STORE.get(rC.id, { type: "json" })).token;
  await action(ev("POST", { id: rC.id, action: "staff_approve", staff: "STAFF" }));
  await action(ev("POST", { id: rC.id, action: "client_revise", token: tokenC }));
  const noteRes = await action(ev("POST", { id: rC.id, action: "submit_revision", token: tokenC, note: "Bigger logo please" }));
  check("note-path revision still -> staff_final", JSON.parse(noteRes.body).status === "staff_final");

  // staff approve -> exported (final) for Path B
  slackPosts.length = 0;
  a = await action(ev("POST", { id: idB, action: "staff_approve", staff: "STAFF" }));
  check("final staff approve -> exported", JSON.parse(a.body).status === "exported");
  check("exported reflects client's own edit", globalThis.__lastPut.message.subject === "Client's own edit");
  check("second AC export happened", acExportCount === exportsBefore + 1);
  check("Slack 'Ready to schedule' (final)", slackPosts.some(p => /Ready to schedule/.test(p.text)));

  // token from A shouldn't work on B
  check("cross-draft token rejected", (await action(ev("POST", { id: idB, action: "client_revise", token: tokenA }))).statusCode !== 200);

  // ---- report ----
  let pass = true;
  for (const [n, ok] of results) { console.log((ok ? "PASS" : "FAIL"), n); if (!ok) pass = false; }
  console.log(pass ? "\nALL WORKFLOW CHECKS PASSED" : "\nSOME CHECKS FAILED");
  process.exit(pass ? 0 : 1);
})();
