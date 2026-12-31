/**
 * Rule 65 bulk pharmacy invoice screening (PapaParse CSV/TSV, pasted text, and OCR text).
 */

import { matchBatch, normalizeBatch } from "./matcher.js";
import { ACT_MAPPING, explainAlert } from "./translator.js";

export const MAX_INVOICE_ROWS = 2000;

const HEADER_ALIASES = {
  batch: new Set(["batch", "batchno", "batch_no", "bno", "lot", "lotno", "lot_no", "batchnumber"]),
  product: new Set([
    "product", "brand", "brandname", "brand_name", "medicine",
    "item", "itemname", "drug", "molecule", "description",
  ]),
  manufacturer: new Set(["manufacturer", "mfg", "mfr", "company", "maker", "vendor", "mfgby"]),
  exp: new Set(["exp", "expiry", "expdate", "exp_date", "expirydate", "validupto"]),
  qty: new Set(["qty", "quantity", "units", "strips", "count", "packqty"]),
  mrp: new Set(["mrp", "rate", "price", "unitprice", "unit_mrp", "amount"]),
};

function canonicalCol(name) {
  const cleaned = String(name || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const [canon, aliases] of Object.entries(HEADER_ALIASES)) {
    if (aliases.has(cleaned)) return canon;
  }
  return null;
}

function parseFloatSafe(val) {
  if (val === null || val === undefined) return 0;
  const s = String(val).trim().replace(/[^0-9.-]/g, "");
  if (!s || s === "." || s === "-") return 0;
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

function parseIntSafe(val) {
  return Math.round(parseFloatSafe(val));
}

function splitCsvLine(line, delimiter = ",") {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseDelimitedMatrix(text, delimiter) {
  const globalPapa = typeof globalThis !== "undefined" ? globalThis.Papa : null;
  if (globalPapa && typeof globalPapa.parse === "function") {
    const parsed = globalPapa.parse(text, {
      delimiter: delimiter || "",
      skipEmptyLines: true,
    });
    if (Array.isArray(parsed?.data) && parsed.data.length > 0) {
      return parsed.data;
    }
  }
  const sep = delimiter || (text.includes("\t") ? "\t" : text.includes("|") ? "|" : ",");
  return text
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter(Boolean)
    .map((ln) => splitCsvLine(ln, sep));
}

export function parseCsvRows(csvText, delimiter = ",") {
  const clean = String(csvText || "").replace(/^\uFEFF/, "").trim();
  if (!clean) throw new Error("Empty CSV content.");

  const matrix = parseDelimitedMatrix(clean, delimiter).filter((r) =>
    r.some((cell) => String(cell || "").trim() !== "")
  );
  if (matrix.length === 0) throw new Error("CSV contains no data rows.");

  const headerRaw = matrix[0];
  const colMap = new Map();
  const usedCanon = new Set();
  headerRaw.forEach((col, idx) => {
    const canon = canonicalCol(col);
    if (canon && !usedCanon.has(canon)) {
      colMap.set(idx, canon);
      usedCanon.add(canon);
    }
  });

  const hasBatchHeader = usedCanon.has("batch");
  const dataRows = hasBatchHeader ? matrix.slice(1) : matrix;
  if (dataRows.length > MAX_INVOICE_ROWS) {
    throw new Error(`Invoice exceeds ${MAX_INVOICE_ROWS} row limit.`);
  }

  const parsed = [];
  if (hasBatchHeader) {
    dataRows.forEach((row, idx) => {
      const item = {
        row_no: idx + 2,
        batch: "",
        product: "",
        manufacturer: "",
        exp: "",
        qty: 0,
        mrp: 0,
      };
      for (const [colIdx, canon] of colMap.entries()) {
        if (colIdx < row.length) {
          const val = String(row[colIdx] ?? "").trim();
          if (canon === "qty") item.qty = parseIntSafe(val);
          else if (canon === "mrp") item.mrp = parseFloatSafe(val);
          else item[canon] = val;
        }
      }
      if (item.batch || item.product) parsed.push(item);
    });
  } else {
    dataRows.forEach((row, idx) => {
      parsed.push({
        row_no: idx + 1,
        batch: String(row[0] ?? "").trim(),
        product: String(row[1] ?? "").trim(),
        manufacturer: String(row[2] ?? "").trim(),
        exp: String(row[3] ?? "").trim(),
        qty: row.length > 4 ? parseIntSafe(row[4]) : 1,
        mrp: row.length > 5 ? parseFloatSafe(row[5]) : 0,
      });
    });
  }

  return parsed;
}

export function parseTextRows(rawText) {
  const text = String(rawText || "").trim();
  if (!text) throw new Error("Invoice text is empty.");

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > MAX_INVOICE_ROWS + 1) {
    throw new Error(`Invoice exceeds ${MAX_INVOICE_ROWS} row limit.`);
  }

  const first = lines[0];
  if (first.includes(",") || first.includes("\t") || first.includes("|")) {
    const sep = first.includes("\t") ? "\t" : first.includes("|") ? "|" : ",";
    return parseCsvRows(text, sep);
  }

  // Freeform OCR / whitespace-separated lines fallback
  const batchTokenRe = /\b([A-Z]{1,4}[-/]?\d[A-Z0-9\-]{2,12}|\d{6,12})\b/i;
  const parsed = [];
  lines.forEach((ln, idx) => {
    const mBatch = ln.match(batchTokenRe);
    if (!mBatch) return;
    const batchVal = mBatch[1];
    const rest = ln.replace(batchVal, " ");
    const nums = rest.match(/\b\d+(?:\.\d{1,2})?\b/g) || [];
    const qty = nums.length >= 2 ? parseIntSafe(nums[nums.length - 2]) : nums.length === 1 ? parseIntSafe(nums[0]) : 1;
    const mrp = nums.length >= 2 ? parseFloatSafe(nums[nums.length - 1]) : 0;
    const expM = ln.match(/\b(20\d{2}[-/]\d{2}|\d{2}[-/]20\d{2})\b/);
    parsed.push({
      row_no: idx + 1,
      batch: batchVal,
      product: ln.slice(0, 60),
      manufacturer: "",
      exp: expM ? expM[1] : "",
      qty: Math.max(1, qty),
      mrp: Math.max(0, mrp),
    });
  });

  if (parsed.length === 0) {
    throw new Error("No batch rows could be parsed from the provided invoice text.");
  }
  return parsed;
}

export function auditInvoiceRows(rows, alerts) {
  if (rows.length > MAX_INVOICE_ROWS) {
    throw new Error(`Invoice exceeds ${MAX_INVOICE_ROWS} row limit.`);
  }

  let recalledCount = 0;
  let nearMatchCount = 0;
  let notReportedCount = 0;
  let quarantinedUnits = 0;
  let totalInrAtRisk = 0;

  const auditedRows = rows.map((row) => {
    const batchRaw = String(row.batch || "").trim();
    const batchNorm = normalizeBatch(batchRaw);
    const qty = Math.max(0, parseIntSafe(row.qty));
    const mrp = Math.max(0, parseFloatSafe(row.mrp));
    const lineValue = Number((qty * mrp).toFixed(2));

    const matchRes = matchBatch(batchRaw, alerts, { nearLimit: 3 });
    const best = matchRes.best_match;

    let auditStatus = "NOT_REPORTED";
    let alert = null;
    let explanation = null;
    let actInfo = null;

    if (matchRes.match_status === "EXACT" && best) {
      auditStatus = "EXACT_RECALL";
      recalledCount++;
      quarantinedUnits += qty;
      totalInrAtRisk += lineValue;
      alert = best.alert;
      explanation = explainAlert(alert);
      actInfo = explanation.act_info;
    } else if (matchRes.match_status === "NEAR_MATCH" && best) {
      auditStatus = "NEAR_MATCH_REVIEW";
      nearMatchCount++;
      quarantinedUnits += qty;
      totalInrAtRisk += lineValue;
      alert = best.alert;
      explanation = explainAlert(alert);
      actInfo = explanation.act_info;
    } else {
      notReportedCount++;
    }

    return {
      row_no: row.row_no,
      batch_no_raw: batchRaw,
      batch_no_norm: batchNorm,
      product: row.product || alert?.brand_name || "",
      manufacturer: row.manufacturer || alert?.manufacturer || "",
      exp: row.exp || "",
      qty,
      mrp: Number(mrp.toFixed(2)),
      line_value_inr: lineValue,
      audit_status: auditStatus,
      similarity: best ? best.similarity : null,
      char_diff: best ? best.char_diff : [],
      matched_alert: alert,
      act_section: actInfo ? actInfo.section : null,
      act_color: actInfo ? actInfo.color : null,
      explanation,
    };
  });

  return {
    summary: {
      rows_audited: auditedRows.length,
      recalled_count: recalledCount,
      near_match_count: nearMatchCount,
      not_reported_count: notReportedCount,
      quarantined_units: quarantinedUnits,
      total_inr_at_risk: Number(totalInrAtRisk.toFixed(2)),
      act_mapping: ACT_MAPPING,
    },
    rows: auditedRows,
  };
}
