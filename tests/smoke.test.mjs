import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as PDFLib from "pdf-lib";

import { matchBatch, normalizeBatch } from "../public/lib/matcher.js";
import { getGlossary } from "../public/lib/translator.js";
import { auditCartonVsStrip, parseCartonQr } from "../public/lib/carton_audit.js";
import { auditInvoiceRows, parseCsvRows } from "../public/lib/invoice_audit.js";
import { buildEscalationPdfBytes, buildQuarantineHtml, buildQuarantinePdfBytes } from "../public/lib/memo_gen.js";

import healthHandler from "../api/health.js";
import statsHandler from "../api/stats.js";
import lookupHandler from "../api/lookup.js";
import cartonAuditHandler from "../api/carton-audit.js";
import watchCheckHandler from "../api/watch-check.js";
import simLateHandler from "../api/simulate/late-state-alert.js";
import simResetHandler from "../api/simulate/reset.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const seedAlerts = JSON.parse(fs.readFileSync(path.join(ROOT, "data/seed_cdsco_alerts.json"), "utf8"));

function mockReq({ method = "GET", url = "/", query = null, body = null } = {}) {
  return { method, url, query, body, headers: {} };
}

function mockRes() {
  const headers = {};
  let rawBody = "";
  return {
    statusCode: 200,
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    end(chunk = "") {
      rawBody += chunk;
    },
    get json() {
      return JSON.parse(rawBody);
    },
    get headers() {
      return headers;
    },
  };
}

test("1. Demo assets and PWA files exist", () => {
  const required = [
    "public/demo_assets/sample_blister_foil.png",
    "public/demo_assets/sample_invoice.csv",
    "public/demo_assets/sample_carton_qr_payload.txt",
    "public/icons/icon-192.png",
    "public/icons/icon-512.png",
    "public/icons/favicon.svg",
    "public/manifest.json",
    "public/sw.js",
  ];
  for (const rel of required) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing expected file: ${rel}`);
  }
});

test("2. Exact lookup (56002222) and weighted O<->0 fuzzy match (DEM0-P4O1 -> DEMO-P401)", async () => {
  assert.equal(normalizeBatch("B.No: DEM0-P4O1"), "DEM0P4O1");

  const exactRes = matchBatch("56002222", seedAlerts);
  assert.equal(exactRes.match_status, "EXACT");
  assert.match(exactRes.best_match.alert.molecule, /Aspirin/i);

  const fuzzyRes = matchBatch("B.No: DEM0-P4O1", seedAlerts);
  assert.equal(fuzzyRes.match_status, "NEAR_MATCH");
  assert.equal(normalizeBatch(fuzzyRes.best_match.alert.batch_no_raw), "DEMOP401");
  assert.ok(fuzzyRes.best_match.distance < 0.5);
  const confused = fuzzyRes.best_match.char_diff.filter((c) => c.op === "confused");
  assert.equal(confused.length, 2);

  // Verify serverless lookup handler too
  const res = mockRes();
  await lookupHandler(mockReq({ query: { batch: "DEM0-P4O1" } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json.match_status, "NEAR_MATCH");
  assert.equal(res.json.best_match.alert.batch_no_norm, "DEMOP401");
});

test("3. 9-field G.S.R. 823(E)/554(E) QR parse and RED Carton-vs-Strip mismatch verdict", async () => {
  const fullQr =
    "(01)08901234567892(10)DEMO-P401(17)270200(11)250301(21)DKV-99881234|" +
    "GENERIC:Pantoprazole 40 mg + Domperidone 30 mg SR|BRAND:PanDom-SR 40|" +
    "MANUFACTURER:Kavach Demo Labs Pvt. Ltd.|LICENSE_NO:UK/SC/P-2021/441";

  const parsed = parseCartonQr(fullQr);
  assert.equal(parsed.gsr_compliance.present_count, 9);
  assert.equal(parsed.gsr_compliance.is_complete, true);

  const mismatch = auditCartonVsStrip(fullQr, "56002222", "2026-12");
  assert.equal(mismatch.verdict, "RED");
  assert.equal(mismatch.batch_comparison, "HARD_MISMATCH");

  const res = mockRes();
  await cartonAuditHandler(
    mockReq({ method: "POST", body: { carton_qr: fullQr, batch_no: "56002222", expiry: "2026-12" } }),
    res
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.json.verdict, "RED");
});

test("4. Rule 65 CSV audit math (qty * mrp INR exposure)", () => {
  const csv = fs.readFileSync(path.join(ROOT, "public/demo_assets/sample_invoice.csv"), "utf8");
  const rows = parseCsvRows(csv);
  assert.equal(rows.length, 6);

  const audit = auditInvoiceRows(rows, seedAlerts);
  assert.equal(audit.summary.rows_audited, 6);
  assert.equal(audit.summary.recalled_count, 2); // 56002222 + DEMO-P401 at baseline
  // 24 * 18.50 + 15 * 148.00 = 444 + 2220 = 2664.00
  assert.equal(audit.summary.total_inr_at_risk, 2664);
});

test("5. HTML escaping (<script>&\") in memo_gen.js and ASCII pdf-lib binary export", async () => {
  const malicious = '<script>alert("xss")</script> & "test"';
  const payload = {
    shop_name: malicious,
    supplier_name: "Distributor & Co",
    invoice_no: "INV&99",
    snapshot_version: 1,
    rows: [
      {
        batch_no_raw: "56002222",
        product: malicious,
        manufacturer: "Mfr & Sons",
        qty: 5,
        mrp: 18.5,
        audit_status: "EXACT_RECALL",
        matched_alert: { category: "NSQ", failed_tests: "Dissolution & <pH>" },
      },
    ],
  };

  const html = buildQuarantineHtml(payload);
  assert.ok(!html.includes("<script>alert"));
  assert.ok(html.includes("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &quot;test&quot;"));
  assert.ok(html.includes("दवा कवच"));

  const qPdf = await buildQuarantinePdfBytes(payload, PDFLib);
  assert.equal(Buffer.from(qPdf.slice(0, 5)).toString("ascii"), "%PDF-");

  const ePdf = await buildEscalationPdfBytes(
    { batch_no: "56002222", brand_name: malicious, alert: { category: "NSQ", state_ut: "West Bengal" } },
    PDFLib
  );
  assert.equal(Buffer.from(ePdf.slice(0, 5)).toString("ascii"), "%PDF-");
});

test("6. Retroactive recall loop (BT-26K409 & DEMO-A14 flip NOT_REPORTED -> RECALLED -> reset)", async () => {
  const watchId = "node-test-watch-01";
  const rReset0 = mockRes();
  await simResetHandler(mockReq({ method: "POST" }), rReset0);
  assert.equal(rReset0.statusCode, 200);

  const rBefore = mockRes();
  await watchCheckHandler(
    mockReq({
      method: "POST",
      body: { watch_id: watchId, batches: [{ batch_no: "BT-26K409" }, { batch_no: "DEMO-A14" }] },
    }),
    rBefore
  );
  assert.equal(rBefore.statusCode, 200);
  const mapBefore = Object.fromEntries(rBefore.json.items.map((i) => [i.batch_no_norm, i.status]));
  assert.equal(mapBefore.BT26K409, "NOT_REPORTED");
  assert.equal(mapBefore.DEMOA14, "NOT_REPORTED");

  const rSim = mockRes();
  await simLateHandler(mockReq({ method: "POST", body: {} }), rSim);
  assert.equal(rSim.statusCode, 200);
  assert.equal(rSim.json.snapshot_version, 2);
  const flagged = new Set(rSim.json.sweep.flagged_items.map((i) => i.batch_no_norm));
  assert.ok(flagged.has("BT26K409"));
  assert.ok(flagged.has("DEMOA14"));

  const rReset1 = mockRes();
  await simResetHandler(mockReq({ method: "POST" }), rReset1);
  assert.equal(rReset1.json.restored_snapshot_version, 1);

  const rHealth = mockRes();
  await healthHandler(mockReq(), rHealth);
  assert.equal(rHealth.statusCode, 200);
  assert.equal(rHealth.json.status, "ok");

  const rStats = mockRes();
  await statsHandler(mockReq(), rStats);
  assert.equal(rStats.statusCode, 200);
  assert.ok(rStats.json.total_alerts >= 20);

  assert.equal(getGlossary().terms.length, 8);
});
