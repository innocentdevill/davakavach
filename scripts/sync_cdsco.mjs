/**
 * CDSCO Public NSQ Sync Script (executed by GitHub Actions cron or manually).
 * Safely fetches https://cdscoonline.gov.in/CDSCO/viewPublicNSQDrug via Node fetch + cheerio,
 * appends new normalized records to data/seed_cdsco_alerts.json, and falls back cleanly if offline.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as cheerio from "cheerio";
import { normalizeBatch } from "../public/lib/matcher.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SEED_PATH = path.join(ROOT, "data/seed_cdsco_alerts.json");
const CDSCO_URL = process.env.CDSCO_PUBLIC_NSQ_URL || "https://cdscoonline.gov.in/CDSCO/viewPublicNSQDrug";

export async function runCdscoSync({ write = true, timeoutMs = 10000 } = {}) {
  const existing = JSON.parse(fs.readFileSync(SEED_PATH, "utf8"));
  const seenNorm = new Set(existing.map((r) => normalizeBatch(r.batch_no_raw)));

  let html = "";
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(CDSCO_URL, {
      signal: ctrl.signal,
      headers: { "User-Agent": "DawaKavach-Sync/1.0" },
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { status: "OFFLINE_FALLBACK", reason: `HTTP ${res.status}`, added: 0, total: existing.length };
    }
    html = await res.text();
  } catch (err) {
    return { status: "OFFLINE_FALLBACK", reason: err.message, added: 0, total: existing.length };
  }

  const $ = cheerio.load(html);
  const table = $("table").first();
  if (!table.length) {
    return { status: "NO_TABLE_FOUND", added: 0, total: existing.length };
  }

  const addedRows = [];
  const monthStr = new Date().toISOString().slice(0, 7);

  table.find("tr").slice(1).each((_idx, tr) => {
    const cols = $(tr)
      .find("td")
      .map((_i, td) => $(td).text().replace(/\s+/g, " ").trim())
      .get();
    if (cols.length < 5) return;

    const batchRaw = cols[2] || "";
    const norm = normalizeBatch(batchRaw);
    if (!norm || seenNorm.has(norm)) return;

    seenNorm.add(norm);
    addedRows.push({
      id: existing.length + addedRows.length + 1,
      batch_no_raw: batchRaw,
      molecule: cols[1] || "See CDSCO Notice",
      brand_name: cols[1] || "See CDSCO Notice",
      manufacturer: cols[3] || "See CDSCO Notice",
      mfg_exp: cols[4] || "See Notice",
      category: "NSQ",
      lab_source: cols[5] || "CDSCO Public NSQ",
      lab_type: "CENTRAL",
      state_ut: "Central / National",
      failed_tests: cols[6] || "Quality Standard Failure",
      reported_month: monthStr,
      source_url: CDSCO_URL,
      remarks: "Synced from CDSCO Public NSQ portal",
      is_demo: false,
    });
  });

  if (addedRows.length > 0 && write) {
    const merged = [...existing, ...addedRows];
    fs.writeFileSync(SEED_PATH, JSON.stringify(merged, null, 2) + "\n", "utf8");
  }

  return {
    status: "SYNCED",
    added: addedRows.length,
    total: existing.length + addedRows.length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runCdscoSync();
  console.log(JSON.stringify(result, null, 2));
}
