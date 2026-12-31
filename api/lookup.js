import { getQuery, handleCorsPreflight, sendJson } from "./_lib/http.js";
import { getAllAlerts } from "./_lib/store.js";
import { matchBatch } from "../public/lib/matcher.js";
import { explainAlert, STATUTORY_DISCLAIMER_EN, STATUTORY_DISCLAIMER_HI } from "../public/lib/translator.js";

export default async function handler(req, res) {
  if (handleCorsPreflight(req, res)) return;
  const q = getQuery(req);
  const batch = String(q.batch || "").trim();
  if (!batch) {
    return sendJson(res, 400, { error: "Missing required query parameter: batch" });
  }
  const includeDemo = q.include_demo !== "false";
  const simActive = q.sim === "1" || q.sim === "true";
  const alerts = await getAllAlerts({ includeDemo, simActive });
  const result = matchBatch(batch, alerts);

  for (const bucket of [result.exact_matches, result.near_matches]) {
    for (const item of bucket) {
      item.explanation = explainAlert(item.alert);
    }
  }
  if (result.best_match && !result.best_match.explanation) {
    result.best_match.explanation = explainAlert(result.best_match.alert);
  }

  sendJson(res, 200, {
    ...result,
    snapshot_version: simActive ? 2 : 1,
    disclaimer_en: STATUTORY_DISCLAIMER_EN,
    disclaimer_hi: STATUTORY_DISCLAIMER_HI,
  });
}
