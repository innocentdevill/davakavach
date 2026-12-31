"""GS1 / Top-level QR parser, G.S.R. 823(E) & G.S.R. 554(E) 9-field validator, and carton-vs-strip cross-check."""

from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import parse_qs, urlparse

from backend.matcher import normalize_batch, weighted_damerau_levenshtein

# G.S.R. 823(E) & G.S.R. 554(E) 9 mandatory fields
GSR_9_FIELDS = [
    ("gtin", "Unique Product Identification Code / GTIN", "अद्वितीय उत्पाद पहचान कोड / GTIN"),
    ("generic_name", "Proper & Generic Name", "मूल जेनेरिक नाम"),
    ("brand_name", "Brand Name", "ब्रांड नाम"),
    ("manufacturer", "Manufacturer Name & Address", "निर्माता का नाम व पता"),
    ("batch_no", "Batch / Lot Number", "बैच / लॉट नंबर"),
    ("mfg_date", "Date of Manufacturing", "निर्माण तिथि"),
    ("exp_date", "Date of Expiry", "समाप्ति तिथि"),
    ("license_no", "Manufacturing License Number", "निर्माण लाइसेंस संख्या"),
    ("serial_verification", "Serial / Verification Metadata", "सीरियल / सत्यापन टोकन"),
]

_GS1_PAREN_RE = re.compile(r"\((\d{2,4})\)([^\(]+)")
_KEY_ALIASES: dict[str, str] = {
    "01": "gtin",
    "gtin": "gtin",
    "uid": "gtin",
    "product_code": "gtin",
    "generic": "generic_name",
    "generic_name": "generic_name",
    "proper_name": "generic_name",
    "molecule": "generic_name",
    "brand": "brand_name",
    "brand_name": "brand_name",
    "product": "brand_name",
    "manufacturer": "manufacturer",
    "mfg_by": "manufacturer",
    "mfr": "manufacturer",
    "10": "batch_no",
    "batch": "batch_no",
    "batch_no": "batch_no",
    "lot": "batch_no",
    "b_no": "batch_no",
    "11": "mfg_date",
    "mfg": "mfg_date",
    "mfg_date": "mfg_date",
    "mfd": "mfg_date",
    "17": "exp_date",
    "exp": "exp_date",
    "exp_date": "exp_date",
    "expiry": "exp_date",
    "lic": "license_no",
    "license": "license_no",
    "license_no": "license_no",
    "mfg_lic": "license_no",
    "21": "serial_verification",
    "serial": "serial_verification",
    "sn": "serial_verification",
    "verify": "serial_verification",
    "url": "serial_verification",
    "storage": "serial_verification",
}


def _format_gs1_yymmdd(raw_val: str) -> str:
    val = raw_val.strip()
    if re.fullmatch(r"\d{6}", val):
        yy = int(val[0:2])
        mm = int(val[2:4])
        dd = int(val[4:6])
        year = 2000 + yy
        if 1 <= mm <= 12:
            if dd == 0:
                return f"{year:04d}-{mm:02d}"
            return f"{year:04d}-{mm:02d}-{dd:02d}"
    return val


def normalize_expiry_ym(raw_exp: str | None) -> str | None:
    """Parse common expiry formats (YYYY-MM, YYYY-MM-DD, MM/YYYY, MM-YY, YYMMDD) to YYYY-MM."""
    if not raw_exp:
        return None
    s = raw_exp.strip().upper()
    if not s:
        return None

    # YYYY-MM or YYYY-MM-DD or YYYY/MM
    m = re.match(r"^(20\d{2})[-/](\d{1,2})(?:[-/]\d{1,2})?$", s)
    if m:
        y, mo = int(m.group(1)), int(m.group(2))
        if 1 <= mo <= 12:
            return f"{y:04d}-{mo:02d}"

    # MM/YYYY or MM-YYYY
    m = re.match(r"^(\d{1,2})[-/](20\d{2})$", s)
    if m:
        mo, y = int(m.group(1)), int(m.group(2))
        if 1 <= mo <= 12:
            return f"{y:04d}-{mo:02d}"

    # MM/YY or MM-YY
    m = re.match(r"^(\d{1,2})[-/](\d{2})$", s)
    if m:
        mo, yy = int(m.group(1)), int(m.group(2))
        if 1 <= mo <= 12:
            return f"{2000 + yy:04d}-{mo:02d}"

    # GS1 YYMMDD
    if re.fullmatch(r"\d{6}", s):
        yy, mo = int(s[0:2]), int(s[2:4])
        if 1 <= mo <= 12:
            return f"{2000 + yy:04d}-{mo:02d}"

    # Month name e.g. OCT-2027 or OCT 27
    months = {
        "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
        "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
    }
    m = re.match(r"^([A-Z]{3})[-/\s]?(20\d{2}|\d{2})$", s)
    if m and m.group(1) in months:
        mo = months[m.group(1)]
        yr_raw = m.group(2)
        yr = int(yr_raw) if len(yr_raw) == 4 else 2000 + int(yr_raw)
        return f"{yr:04d}-{mo:02d}"

    return None


def parse_carton_qr(raw_payload: str) -> dict[str, Any]:
    """Parse GS1 parenthesized AIs, JSON, URL query params, or pipe/newline KEY:VALUE payloads."""
    raw = (raw_payload or "").strip()
    extracted: dict[str, str] = {}
    detected_format = "STRUCTURED_TEXT"

    if not raw:
        return _build_gsr_report(raw, extracted, "EMPTY")

    # 1) JSON object
    if raw.startswith("{") and raw.endswith("}"):
        try:
            obj = json.loads(raw)
            if isinstance(obj, dict):
                detected_format = "JSON"
                for k, v in obj.items():
                    mapped = _KEY_ALIASES.get(str(k).strip().lower())
                    if mapped and v is not None and str(v).strip():
                        extracted[mapped] = str(v).strip()
        except json.JSONDecodeError:
            pass

    # 2) GS1 parenthesized AIs: e.g. (01)...(10)...(17)...(11)...(21)...
    gs1_matches = _GS1_PAREN_RE.findall(raw)
    if gs1_matches:
        detected_format = "GS1_AI"
        for ai, val in gs1_matches:
            val_clean = val.strip(" |\r\n\t;")
            mapped = _KEY_ALIASES.get(ai)
            if mapped and val_clean:
                if ai in ("11", "17"):
                    extracted[mapped] = _format_gs1_yymmdd(val_clean)
                else:
                    extracted[mapped] = val_clean

    # 3) URL query params
    if raw.lower().startswith(("http://", "https://")):
        detected_format = "URL"
        parsed = urlparse(raw)
        qs = parse_qs(parsed.query)
        for k, vals in qs.items():
            mapped = _KEY_ALIASES.get(k.strip().lower())
            if mapped and vals:
                extracted[mapped] = vals[0].strip()
        if "serial_verification" not in extracted:
            extracted["serial_verification"] = raw

    # 4) Pipe / newline / semicolon KEY:VALUE or KEY=VALUE segments (can supplement GS1 AIs)
    segments = re.split(r"[\r\n|;]+", raw)
    for seg in segments:
        seg = seg.strip()
        if not seg:
            continue
        # Ignore segments that are pure GS1 parenthesized strings already parsed
        if seg.startswith("(") and ":" not in seg and "=" not in seg:
            continue
        m = re.match(r"^([A-Za-z0-9_.\s/]{2,32}?)\s*[:=]\s*(.+)$", seg)
        if not m:
            continue
        raw_key = re.sub(r"[^a-z0-9]+", "_", m.group(1).strip().lower()).strip("_")
        val = m.group(2).strip()
        mapped = _KEY_ALIASES.get(raw_key)
        if mapped and val and mapped not in extracted:
            extracted[mapped] = val

    # 5) Raw unparenthesized FNC1/ASCII GS1 fallback if still missing batch/gtin
    if not extracted:
        m_gtin = re.search(r"01(\d{14})", raw)
        if m_gtin:
            detected_format = "GS1_COMPACT"
            extracted["gtin"] = m_gtin.group(1)
        m_exp = re.search(r"17(\d{6})", raw)
        if m_exp:
            extracted["exp_date"] = _format_gs1_yymmdd(m_exp.group(1))
        m_mfg = re.search(r"11(\d{6})", raw)
        if m_mfg:
            extracted["mfg_date"] = _format_gs1_yymmdd(m_mfg.group(1))

    return _build_gsr_report(raw, extracted, detected_format)


def _build_gsr_report(raw: str, extracted: dict[str, str], detected_format: str) -> dict[str, Any]:
    checklist: list[dict[str, Any]] = []
    present_count = 0
    for key, label_en, label_hi in GSR_9_FIELDS:
        val = extracted.get(key, "").strip()
        present = bool(val)
        if present:
            present_count += 1
        checklist.append(
            {
                "field": key,
                "label_en": label_en,
                "label_hi": label_hi,
                "present": present,
                "value": val or None,
            }
        )

    batch_norm = normalize_batch(extracted.get("batch_no"))
    exp_ym = normalize_expiry_ym(extracted.get("exp_date"))

    return {
        "raw_payload": raw,
        "format": detected_format,
        "fields": extracted,
        "batch_no_raw": extracted.get("batch_no"),
        "batch_no_norm": batch_norm,
        "exp_normalized": exp_ym,
        "gsr_compliance": {
            "regulation": "G.S.R. 823(E) & G.S.R. 554(E)",
            "present_count": present_count,
            "total_required": 9,
            "is_complete": present_count == 9,
            "checklist": checklist,
        },
    }


def audit_carton_vs_strip(
    carton_qr: str,
    strip_batch_no: str,
    strip_expiry: str | None = None,
) -> dict[str, Any]:
    """Compare parsed carton QR batch & expiry against cut-strip batch & expiry."""
    parsed = parse_carton_qr(carton_qr)
    carton_batch_raw = parsed.get("batch_no_raw") or ""
    carton_batch_norm = parsed.get("batch_no_norm") or ""
    strip_batch_norm = normalize_batch(strip_batch_no)

    carton_exp_ym = parsed.get("exp_normalized")
    strip_exp_ym = normalize_expiry_ym(strip_expiry)

    gsr = parsed["gsr_compliance"]
    reasons_en: list[str] = []
    reasons_hi: list[str] = []

    if not carton_batch_norm:
        verdict = "AMBER"
        reasons_en.append("Carton QR payload does not contain a readable Batch/Lot number.")
        reasons_hi.append("कार्टन QR में पठनीय बैच/लॉट नंबर उपलब्ध नहीं है।")
        batch_comparison = "MISSING_CARTON_BATCH"
        batch_diff: list[dict[str, Any]] = []
    elif not strip_batch_norm:
        verdict = "AMBER"
        reasons_en.append("Cut-strip batch number was not provided for cross-check.")
        reasons_hi.append("मिलान के लिए कट-स्ट्रिप बैच नंबर दर्ज नहीं किया गया है।")
        batch_comparison = "MISSING_STRIP_BATCH"
        batch_diff = []
    elif carton_batch_norm == strip_batch_norm:
        verdict = "GREEN"
        batch_comparison = "EXACT_MATCH"
        batch_diff = [
            {"op": "equal", "input_char": c, "target_char": c, "cost": 0.0}
            for c in strip_batch_norm
        ]
    else:
        dist, diff_ops = weighted_damerau_levenshtein(strip_batch_norm, carton_batch_norm)
        max_len = max(len(strip_batch_norm), len(carton_batch_norm), 1)
        similarity = 1.0 - (dist / max_len)
        batch_diff = diff_ops
        if dist <= 1.2 and similarity >= 0.78:
            verdict = "AMBER"
            batch_comparison = "OCR_NEAR_MATCH"
            reasons_en.append(
                f"Strip batch '{strip_batch_norm}' closely resembles carton batch '{carton_batch_norm}' (possible foil OCR character confusion like O/0 or B/8). Verify visually."
            )
            reasons_hi.append(
                f"स्ट्रिप बैच '{strip_batch_norm}' कार्टन बैच '{carton_batch_norm}' से लगभग मिलता है (O/0 या B/8 जैसी प्रिंट/OCR त्रुटि संभव)। कृपया आंखों से जांचें।"
            )
        else:
            verdict = "RED"
            batch_comparison = "HARD_MISMATCH"
            reasons_en.append(
                f"CRITICAL MISMATCH: Carton batch '{carton_batch_norm}' does NOT match strip batch '{strip_batch_norm}'. Potential repacking or spurious drug under Section 17/17B."
            )
            reasons_hi.append(
                f"गंभीर अंतर: कार्टन बैच '{carton_batch_norm}' स्ट्रिप बैच '{strip_batch_norm}' से मेल नहीं खाता। धारा 17/17B के तहत रीपैकिंग या नकली दवा की आशंका।"
            )

    # Expiry cross-check
    expiry_comparison = "NOT_CHECKED"
    if carton_exp_ym and strip_exp_ym:
        if carton_exp_ym == strip_exp_ym:
            expiry_comparison = "EXACT_MATCH"
        else:
            expiry_comparison = "HARD_MISMATCH"
            verdict = "RED"
            reasons_en.append(
                f"CRITICAL EXPIRY MISMATCH: Carton expiry '{carton_exp_ym}' differs from strip expiry '{strip_exp_ym}'."
            )
            reasons_hi.append(
                f"गंभीर समाप्ति तिथि अंतर: कार्टन समाप्ति '{carton_exp_ym}' और स्ट्रिप समाप्ति '{strip_exp_ym}' अलग-अलग हैं।"
            )
    elif strip_expiry and not strip_exp_ym:
        expiry_comparison = "UNPARSED_STRIP_EXPIRY"
        if verdict == "GREEN":
            verdict = "AMBER"
        reasons_en.append("Could not parse strip expiry format; use YYYY-MM or MM/YYYY.")
        reasons_hi.append("स्ट्रिप की समाप्ति तिथि पढ़ी नहीं जा सकी; YYYY-MM या MM/YYYY में लिखें।")

    # GSR completeness check downgrades GREEN to AMBER if < 9 fields
    if not gsr["is_complete"]:
        if verdict == "GREEN":
            verdict = "AMBER"
        reasons_en.append(
            f"G.S.R. 823(E)/554(E) QR payload has {gsr['present_count']}/9 mandatory fields."
        )
        reasons_hi.append(
            f"G.S.R. 823(E)/554(E) QR डेटा में केवल {gsr['present_count']}/9 अनिवार्य फ़ील्ड मौजूद हैं।"
        )

    if verdict == "GREEN" and not reasons_en:
        reasons_en.append(
            "Carton QR batch, expiry, and all 9 G.S.R. 823(E)/554(E) fields match the cut strip cleanly."
        )
        reasons_hi.append(
            "कार्टन QR बैच, समाप्ति तिथि और सभी 9 G.S.R. 823(E)/554(E) फ़ील्ड कट-स्ट्रिप से पूरी तरह मेल खाते हैं।"
        )

    return {
        "verdict": verdict,
        "batch_comparison": batch_comparison,
        "expiry_comparison": expiry_comparison,
        "carton_batch_raw": carton_batch_raw,
        "carton_batch_norm": carton_batch_norm,
        "strip_batch_raw": strip_batch_no,
        "strip_batch_norm": strip_batch_norm,
        "carton_exp_normalized": carton_exp_ym,
        "strip_exp_normalized": strip_exp_ym,
        "batch_char_diff": batch_diff,
        "reasons_en": reasons_en,
        "reasons_hi": reasons_hi,
        "parsed_qr": parsed,
    }
