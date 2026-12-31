import { handleCorsPreflight, sendJson } from "./_lib/http.js";
import { getStats, isTursoEnabled } from "./_lib/store.js";
import { STATUTORY_DISCLAIMER_EN, STATUTORY_DISCLAIMER_HI } from "../public/lib/translator.js";

export default async function handler(req, res) {
  if (handleCorsPreflight(req, res)) return;
  const stats = await getStats();
  sendJson(res, 200, {
    status: "ok",
    service: "DawaKavach",
    runtime: "vercel-nodejs-esm",
    storage_mode: isTursoEnabled() ? "TURSO_LIBSQL" : "ZERO_DB_LOCAL_FIRST",
    timestamp: new Date().toISOString(),
    alert_count: stats.total_alerts,
    snapshot_version: stats.latest_snapshot?.version || 1,
    snapshot_label: stats.latest_snapshot?.label || "Baseline (v1)",
    statutory_disclaimer_en: STATUTORY_DISCLAIMER_EN,
    statutory_disclaimer_hi: STATUTORY_DISCLAIMER_HI,
  });
}
