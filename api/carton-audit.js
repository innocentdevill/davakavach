import { handleCorsPreflight, readJsonBody, sendJson } from "./_lib/http.js";
import { getAllAlerts } from "./_lib/store.js";
import { auditCartonVsStrip, parseCartonQr } from "../public/lib/carton_audit.js";
import { matchBatch } from "../public/lib/matcher.js";
import { explainAlert, STATUTORY_DISCLAIMER_EN, STATUTORY_DISCLAIMER_HI } from "../public/lib/translator.js";

export default async function handler(req, res) {
  if (handleCorsPreflight(req, res)) return;
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Method not allowed. Use POST." });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (_e) {
    return sendJson(res, 400, { error: "Invalid JSON body." });
  }

  const rawQr = String(body.carton_qr || body.raw_qr || "").trim();
  if (!rawQr) {
    return sendJson(res, 400, { error: "Missing carton_qr / raw_qr payload." });
  }

  const includeDemo = body.include_demo !== false;
  const simActive = Boolean(body.sim_active);
  const alerts = await getAllAlerts({ includeDemo, simActive });

  const enrich = (m) => {
    for (const b of [m.exact_matches, m.near_matches]) {
      for (const item of b) item.explanation = explainAlert(item.alert);
    }
    if (m.best_match && !m.best_match.explanation) {
      m.best_match.explanation = explainAlert(m.best_match.alert);
    }
    return m;
  };

  // Parse-only mode if batch_no is omitted
  if (!body.batch_no) {
    const parsedQr = parseCartonQr(rawQr);
    const lookup = parsedQr.batch_no_norm
      ? enrich(matchBatch(parsedQr.batch_no_raw || parsedQr.batch_no_norm, alerts))
      : null;
    return sendJson(res, 200, { parsed_qr: parsedQr, lookup });
  }

  const audit = auditCartonVsStrip(rawQr, String(body.batch_no), body.expiry || null);
  const stripLookup = enrich(matchBatch(String(body.batch_no), alerts));
  const cartonBatch = audit.carton_batch_raw || audit.carton_batch_norm || "";
  const cartonLookup = cartonBatch ? enrich(matchBatch(cartonBatch, alerts)) : null;

  sendJson(res, 200, {
    ...audit,
    strip_lookup: stripLookup,
    carton_lookup: cartonLookup,
    disclaimer_en: STATUTORY_DISCLAIMER_EN,
    disclaimer_hi: STATUTORY_DISCLAIMER_HI,
  });
}
