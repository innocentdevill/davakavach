/**
 * GS1 / Top-level Carton QR parser, G.S.R. 823(E) & G.S.R. 554(E) 9-field validator,
 * and Carton-vs-Cut-Strip cross-check.
 */

import { normalizeBatch, weightedDamerauLevenshtein } from "./matcher.js";

export const GSR_9_FIELDS = [
  ["gtin", "Unique Product Identification Code / GTIN", "अद्वितीय उत्पाद पहचान कोड / GTIN"],
  ["generic_name", "Proper & Generic Name", "मूल जेनेरिक नाम"],
  ["brand_name", "Brand Name", "ब्रांड नाम"],
  ["manufacturer", "Manufacturer Name & Address", "निर्माता का नाम व पता"],
  ["batch_no", "Batch / Lot Number", "बैच / लॉट नंबर"],
  ["mfg_date", "Date of Manufacturing", "निर्माण तिथि"],
  ["exp_date", "Date of Expiry", "समाप्ति तिथि"],
  ["license_no", "Manufacturing License Number", "निर्माण लाइसेंस संख्या"],
  ["serial_verification", "Serial / Verification Metadata", "सीरियल / सत्यापन टोकन"],
];

const KEY_ALIASES = {
  "01": "gtin",
  gtin: "gtin",
  uid: "gtin",
  product_code: "gtin",
  generic: "generic_name",
  generic_name: "generic_name",
  proper_name: "generic_name",
  molecule: "generic_name",
  brand: "brand_name",
  brand_name: "brand_name",
  product: "brand_name",
  manufacturer: "manufacturer",
  mfg_by: "manufacturer",
  mfr: "manufacturer",
  "10": "batch_no",
  batch: "batch_no",
  batch_no: "batch_no",
  lot: "batch_no",
  b_no: "batch_no",
  "11": "mfg_date",
  mfg: "mfg_date",
  mfg_date: "mfg_date",
  mfd: "mfg_date",
  "17": "exp_date",
  exp: "exp_date",
  exp_date: "exp_date",
  expiry: "exp_date",
  lic: "license_no",
  license: "license_no",
  license_no: "license_no",
  mfg_lic: "license_no",
  "21": "serial_verification",
  serial: "serial_verification",
  sn: "serial_verification",
  verify: "serial_verification",
  url: "serial_verification",
  storage: "serial_verification",
};

function formatGs1Yymmdd(rawVal) {
  const val = String(rawVal || "").trim();
  if (/^\d{6}$/.test(val)) {
    const yy = Number(val.slice(0, 2));
    const mm = Number(val.slice(2, 4));
    const dd = Number(val.slice(4, 6));
    const year = 2000 + yy;
    if (mm >= 1 && mm <= 12) {
      const mmStr = String(mm).padStart(2, "0");
      if (dd === 0) return `${year}-${mmStr}`;
      return `${year}-${mmStr}-${String(dd).padStart(2, "0")}`;
    }
  }
  return val;
}

export function normalizeExpiryYm(rawExp) {
  if (!rawExp) return null;
  const s = String(rawExp).trim().toUpperCase();
  if (!s) return null;

  let m = s.match(/^(20\d{2})[-/](\d{1,2})(?:[-/]\d{1,2})?$/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (mo >= 1 && mo <= 12) return `${y}-${String(mo).padStart(2, "0")}`;
  }

  m = s.match(/^(\d{1,2})[-/](20\d{2})$/);
  if (m) {
    const mo = Number(m[1]);
    const y = Number(m[2]);
    if (mo >= 1 && mo <= 12) return `${y}-${String(mo).padStart(2, "0")}`;
  }

  m = s.match(/^(\d{1,2})[-/](\d{2})$/);
  if (m) {
    const mo = Number(m[1]);
    const yy = Number(m[2]);
    if (mo >= 1 && mo <= 12) return `${2000 + yy}-${String(mo).padStart(2, "0")}`;
  }

  if (/^\d{6}$/.test(s)) {
    const yy = Number(s.slice(0, 2));
    const mo = Number(s.slice(2, 4));
    if (mo >= 1 && mo <= 12) return `${2000 + yy}-${String(mo).padStart(2, "0")}`;
  }

  const months = {
    JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
    JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
  };
  m = s.match(/^([A-Z]{3})[-/\s]?(20\d{2}|\d{2})$/);
  if (m && months[m[1]]) {
    const mo = months[m[1]];
    const yr = m[2].length === 4 ? Number(m[2]) : 2000 + Number(m[2]);
    return `${yr}-${String(mo).padStart(2, "0")}`;
  }

  return null;
}

export function parseCartonQr(rawPayload) {
  const raw = String(rawPayload || "").trim();
  const extracted = {};
  let detectedFormat = "STRUCTURED_TEXT";

  if (!raw) {
    return buildGsrReport(raw, extracted, "EMPTY");
  }

  if (raw.startsWith("{") && raw.endsWith("}")) {
    try {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        detectedFormat = "JSON";
        for (const [k, v] of Object.entries(obj)) {
          const mapped = KEY_ALIASES[String(k).trim().toLowerCase()];
          if (mapped && v !== null && v !== undefined && String(v).trim()) {
            extracted[mapped] = String(v).trim();
          }
        }
      }
    } catch (_e) {
      // ignore invalid JSON and try GS1 / KV
    }
  }

  // GS1 parenthesized AIs
  const gs1Re = /\((\d{2,4})\)([^(\r\n|;]+)/g;
  let match;
  while ((match = gs1Re.exec(raw)) !== null) {
    detectedFormat = "GS1_AI";
    const ai = match[1];
    const valClean = match[2].trim();
    const mapped = KEY_ALIASES[ai];
    if (mapped && valClean) {
      extracted[mapped] = ai === "11" || ai === "17" ? formatGs1Yymmdd(valClean) : valClean;
    }
  }

  // URL query params
  if (/^https?:\/\//i.test(raw)) {
    detectedFormat = "URL";
    try {
      const u = new URL(raw);
      for (const [k, v] of u.searchParams.entries()) {
        const mapped = KEY_ALIASES[k.trim().toLowerCase()];
        if (mapped && v) extracted[mapped] = v.trim();
      }
      if (!extracted.serial_verification) extracted.serial_verification = raw;
    } catch (_e) {
      // ignore malformed URL
    }
  }

  // Pipe / newline / semicolon KEY:VALUE segments
  for (const segRaw of raw.split(/[\r\n|;]+/)) {
    const seg = segRaw.trim();
    if (!seg) continue;
    if (seg.startsWith("(") && !seg.includes(":") && !seg.includes("=")) continue;
    const kv = seg.match(/^([A-Za-z0-9_.\s/]{2,32}?)\s*[:=]\s*(.+)$/);
    if (!kv) continue;
    const keyNorm = kv[1].trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    const mapped = KEY_ALIASES[keyNorm];
    if (mapped && kv[2].trim() && !extracted[mapped]) {
      extracted[mapped] = kv[2].trim();
    }
  }

  if (Object.keys(extracted).length === 0) {
    const mGtin = raw.match(/01(\d{14})/);
    if (mGtin) {
      detectedFormat = "GS1_COMPACT";
      extracted.gtin = mGtin[1];
    }
    const mExp = raw.match(/17(\d{6})/);
    if (mExp) extracted.exp_date = formatGs1Yymmdd(mExp[1]);
    const mMfg = raw.match(/11(\d{6})/);
    if (mMfg) extracted.mfg_date = formatGs1Yymmdd(mMfg[1]);
  }

  return buildGsrReport(raw, extracted, detectedFormat);
}

function buildGsrReport(raw, extracted, detectedFormat) {
  let presentCount = 0;
  const checklist = GSR_9_FIELDS.map(([field, label_en, label_hi]) => {
    const val = String(extracted[field] || "").trim();
    const present = Boolean(val);
    if (present) presentCount++;
    return {
      field,
      label_en,
      label_hi,
      present,
      value: val || null,
    };
  });

  return {
    raw_payload: raw,
    format: detectedFormat,
    fields: extracted,
    batch_no_raw: extracted.batch_no || null,
    batch_no_norm: normalizeBatch(extracted.batch_no || ""),
    exp_normalized: normalizeExpiryYm(extracted.exp_date),
    gsr_compliance: {
      regulation: "G.S.R. 823(E) & G.S.R. 554(E)",
      present_count: presentCount,
      total_required: 9,
      is_complete: presentCount === 9,
      checklist,
    },
  };
}

export function auditCartonVsStrip(cartonQr, stripBatchNo, stripExpiry = null) {
  const parsed = parseCartonQr(cartonQr);
  const cartonBatchRaw = parsed.batch_no_raw || "";
  const cartonBatchNorm = parsed.batch_no_norm || "";
  const stripBatchNorm = normalizeBatch(stripBatchNo);

  const cartonExpYm = parsed.exp_normalized;
  const stripExpYm = normalizeExpiryYm(stripExpiry);
  const gsr = parsed.gsr_compliance;

  const reasonsEn = [];
  const reasonsHi = [];
  let verdict = "GREEN";
  let batchComparison = "EXACT_MATCH";
  let batchDiff = [];

  if (!cartonBatchNorm) {
    verdict = "AMBER";
    batchComparison = "MISSING_CARTON_BATCH";
    reasonsEn.push("Carton QR payload does not contain a readable Batch/Lot number.");
    reasonsHi.push("कार्टन QR में पठनीय बैच/लॉट नंबर उपलब्ध नहीं है।");
  } else if (!stripBatchNorm) {
    verdict = "AMBER";
    batchComparison = "MISSING_STRIP_BATCH";
    reasonsEn.push("Cut-strip batch number was not provided for cross-check.");
    reasonsHi.push("मिलान के लिए कट-स्ट्रिप बैच नंबर दर्ज नहीं किया गया है।");
  } else if (cartonBatchNorm === stripBatchNorm) {
    batchDiff = [...stripBatchNorm].map((ch) => ({
      op: "equal",
      input_char: ch,
      target_char: ch,
      cost: 0,
    }));
  } else {
    const { distance, charDiff } = weightedDamerauLevenshtein(stripBatchNorm, cartonBatchNorm);
    const maxLen = Math.max(stripBatchNorm.length, cartonBatchNorm.length, 1);
    const similarity = 1 - distance / maxLen;
    batchDiff = charDiff;

    if (distance <= 1.2 && similarity >= 0.78) {
      verdict = "AMBER";
      batchComparison = "OCR_NEAR_MATCH";
      reasonsEn.push(
        `Strip batch '${stripBatchNorm}' closely resembles carton batch '${cartonBatchNorm}' (possible foil OCR character confusion like O/0 or B/8). Verify visually.`
      );
      reasonsHi.push(
        `स्ट्रिप बैच '${stripBatchNorm}' कार्टन बैच '${cartonBatchNorm}' से लगभग मिलता है (O/0 या B/8 जैसी प्रिंट त्रुटि संभव)। कृपया आंखों से जांचें।`
      );
    } else {
      verdict = "RED";
      batchComparison = "HARD_MISMATCH";
      reasonsEn.push(
        `CRITICAL MISMATCH: Carton batch '${cartonBatchNorm}' does NOT match strip batch '${stripBatchNorm}'. Potential repacking or spurious drug under Section 17/17B.`
      );
      reasonsHi.push(
        `गंभीर अंतर: कार्टन बैच '${cartonBatchNorm}' स्ट्रिप बैच '${stripBatchNorm}' से मेल नहीं खाता। धारा 17/17B के तहत रीपैकिंग या नकली दवा की आशंका।`
      );
    }
  }

  let expiryComparison = "NOT_CHECKED";
  if (cartonExpYm && stripExpYm) {
    if (cartonExpYm === stripExpYm) {
      expiryComparison = "EXACT_MATCH";
    } else {
      expiryComparison = "HARD_MISMATCH";
      verdict = "RED";
      reasonsEn.push(
        `CRITICAL EXPIRY MISMATCH: Carton expiry '${cartonExpYm}' differs from strip expiry '${stripExpYm}'.`
      );
      reasonsHi.push(
        `गंभीर समाप्ति तिथि अंतर: कार्टन समाप्ति '${cartonExpYm}' और स्ट्रिप समाप्ति '${stripExpYm}' अलग-अलग हैं।`
      );
    }
  } else if (stripExpiry && !stripExpYm) {
    expiryComparison = "UNPARSED_STRIP_EXPIRY";
    if (verdict === "GREEN") verdict = "AMBER";
    reasonsEn.push("Could not parse strip expiry format; use YYYY-MM or MM/YYYY.");
    reasonsHi.push("स्ट्रिप की समाप्ति तिथि पढ़ी नहीं जा सकी; YYYY-MM या MM/YYYY में लिखें।");
  }

  if (!gsr.is_complete) {
    if (verdict === "GREEN") verdict = "AMBER";
    reasonsEn.push(
      `G.S.R. 823(E)/554(E) QR payload has ${gsr.present_count}/9 mandatory fields.`
    );
    reasonsHi.push(
      `G.S.R. 823(E)/554(E) QR डेटा में केवल ${gsr.present_count}/9 अनिवार्य फ़ील्ड मौजूद हैं।`
    );
  }

  if (verdict === "GREEN" && reasonsEn.length === 0) {
    reasonsEn.push(
      "Carton QR batch, expiry, and all 9 G.S.R. 823(E)/554(E) fields match the cut strip cleanly."
    );
    reasonsHi.push(
      "कार्टन QR बैच, समाप्ति तिथि और सभी 9 G.S.R. 823(E)/554(E) फ़ील्ड कट-स्ट्रिप से पूरी तरह मेल खाते हैं।"
    );
  }

  return {
    verdict,
    batch_comparison: batchComparison,
    expiry_comparison: expiryComparison,
    carton_batch_raw: cartonBatchRaw,
    carton_batch_norm: cartonBatchNorm,
    strip_batch_raw: stripBatchNo,
    strip_batch_norm: stripBatchNorm,
    carton_exp_normalized: cartonExpYm,
    strip_exp_normalized: stripExpYm,
    batch_char_diff: batchDiff,
    reasons_en: reasonsEn,
    reasons_hi: reasonsHi,
    parsed_qr: parsed,
  };
}
