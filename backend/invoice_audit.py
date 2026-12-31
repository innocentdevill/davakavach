"""Bulk Rule 65 pharmacy invoice screening (CSV, pasted rows, and OCR text)."""

from __future__ import annotations

import csv
import io
import re
from typing import Any

from backend.config import ACT_MAPPING, MAX_CSV_BYTES, MAX_INVOICE_ROWS
from backend.matcher import match_batch, normalize_batch
from backend.translator import explain_alert

_HEADER_ALIASES = {
    "batch": {"batch", "batchno", "batch_no", "bno", "lot", "lotno", "lot_no", "batchnumber"},
    "product": {"product", "brand", "brandname", "brand_name", "medicine", "item", "itemname", "drug", "molecule", "description"},
    "manufacturer": {"manufacturer", "mfg", "mfr", "company", "maker", "vendor", "mfgby"},
    "exp": {"exp", "expiry", "expdate", "exp_date", "expirydate", "validupto"},
    "qty": {"qty", "quantity", "units", "strips", "count", "packqty"},
    "mrp": {"mrp", "rate", "price", "unitprice", "unit_mrp", "amount"},
}


def _canonical_col(name: str) -> str | None:
    cleaned = re.sub(r"[^a-z0-9]", "", (name or "").strip().lower())
    for canonical, aliases in _HEADER_ALIASES.items():
        if cleaned in aliases:
            return canonical
    return None


def _parse_float(val: Any) -> float:
    if val is None:
        return 0.0
    s = re.sub(r"[^0-9.\-]", "", str(val).strip())
    if not s or s in (".", "-"):
        return 0.0
    try:
        return max(0.0, float(s))
    except ValueError:
        return 0.0


def _parse_int(val: Any) -> int:
    return int(round(_parse_float(val)))


def parse_csv_rows(raw_bytes: bytes) -> list[dict[str, Any]]:
    """Decode and parse CSV bytes with flexible header aliasing and row caps."""
    if not raw_bytes:
        raise ValueError("Empty CSV file.")
    if len(raw_bytes) > MAX_CSV_BYTES:
        raise OverflowError(f"CSV file exceeds {MAX_CSV_BYTES // (1024 * 1024)} MB limit.")

    try:
        text = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw_bytes.decode("latin-1", errors="replace")

    reader = csv.reader(io.StringIO(text))
    all_rows = [r for r in reader if any(cell.strip() for cell in r)]
    if not all_rows:
        raise ValueError("CSV contains no data rows.")

    header_raw = all_rows[0]
    col_map: dict[int, str] = {}
    for idx, col in enumerate(header_raw):
        canon = _canonical_col(col)
        if canon and canon not in col_map.values():
            col_map[idx] = canon

    data_rows = all_rows[1:] if "batch" in col_map.values() else all_rows
    if len(data_rows) > MAX_INVOICE_ROWS:
        raise OverflowError(f"Invoice exceeds {MAX_INVOICE_ROWS} row limit.")

    parsed: list[dict[str, Any]] = []
    if "batch" in col_map.values():
        for line_no, row in enumerate(data_rows, start=2):
            item: dict[str, Any] = {"row_no": line_no, "batch": "", "product": "", "manufacturer": "", "exp": "", "qty": 0, "mrp": 0.0}
            for idx, canon in col_map.items():
                if idx < len(row):
                    val = row[idx].strip()
                    if canon == "qty":
                        item["qty"] = _parse_int(val)
                    elif canon == "mrp":
                        item["mrp"] = _parse_float(val)
                    else:
                        item[canon] = val
            if item["batch"] or item["product"]:
                parsed.append(item)
    else:
        # Headerless positional CSV fallback: batch,product,manufacturer,exp,qty,mrp
        for line_no, row in enumerate(data_rows, start=1):
            parsed.append(
                {
                    "row_no": line_no,
                    "batch": row[0].strip() if len(row) > 0 else "",
                    "product": row[1].strip() if len(row) > 1 else "",
                    "manufacturer": row[2].strip() if len(row) > 2 else "",
                    "exp": row[3].strip() if len(row) > 3 else "",
                    "qty": _parse_int(row[4]) if len(row) > 4 else 1,
                    "mrp": _parse_float(row[5]) if len(row) > 5 else 0.0,
                }
            )
    return parsed


def parse_text_rows(raw_text: str) -> list[dict[str, Any]]:
    """Parse pasted CSV, TSV, pipe-separated, or freeform OCR invoice lines."""
    text = (raw_text or "").strip()
    if not text:
        raise ValueError("Invoice text is empty.")
    if len(text.encode("utf-8")) > MAX_CSV_BYTES:
        raise OverflowError("Pasted invoice text exceeds 2 MB limit.")

    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    if len(lines) > MAX_INVOICE_ROWS + 1:
        raise OverflowError(f"Invoice exceeds {MAX_INVOICE_ROWS} row limit.")

    # Detect delimited tabular text (comma, tab, or pipe)
    first = lines[0]
    if "," in first or "\t" in first or "|" in first:
        sep = "\t" if "\t" in first else ("|" if "|" in first else ",")
        if sep == ",":
            return parse_csv_rows(text.encode("utf-8"))
        split_lines = [[c.strip() for c in ln.split(sep)] for ln in lines]
        # Convert to CSV bytes and reuse parse_csv_rows for consistent header aliasing
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerows(split_lines)
        return parse_csv_rows(buf.getvalue().encode("utf-8"))

    # Freeform OCR / whitespace-separated lines fallback
    parsed: list[dict[str, Any]] = []
    batch_token_re = re.compile(r"\b([A-Z]{1,4}[-/]?\d[A-Z0-9\-]{2,12}|\d{6,12})\b", re.IGNORECASE)
    for idx, ln in enumerate(lines, start=1):
        m_batch = batch_token_re.search(ln)
        if not m_batch:
            continue
        batch_val = m_batch.group(1)
        nums = re.findall(r"\b\d+(?:\.\d{1,2})?\b", ln.replace(batch_val, " "))
        qty = int(float(nums[-2])) if len(nums) >= 2 else (int(float(nums[0])) if len(nums) == 1 else 1)
        mrp = float(nums[-1]) if len(nums) >= 2 else 0.0
        exp_m = re.search(r"\b(20\d{2}[-/]\d{2}|\d{2}[-/]20\d{2})\b", ln)
        parsed.append(
            {
                "row_no": idx,
                "batch": batch_val,
                "product": ln[:60],
                "manufacturer": "",
                "exp": exp_m.group(1) if exp_m else "",
                "qty": max(1, qty),
                "mrp": max(0.0, mrp),
            }
        )
    if not parsed:
        raise ValueError("No batch rows could be parsed from the provided invoice text.")
    return parsed


def audit_invoice_rows(rows: list[dict[str, Any]], alerts: list[dict[str, Any]]) -> dict[str, Any]:
    """Screen invoice rows against alerts and compute Rule 65 totals."""
    if len(rows) > MAX_INVOICE_ROWS:
        raise OverflowError(f"Invoice exceeds {MAX_INVOICE_ROWS} row limit.")

    audited_rows: list[dict[str, Any]] = []
    recalled_count = 0
    near_match_count = 0
    not_reported_count = 0
    quarantined_units = 0
    total_inr_at_risk = 0.0

    for row in rows:
        batch_raw = str(row.get("batch") or "").strip()
        batch_norm = normalize_batch(batch_raw)
        qty = max(0, _parse_int(row.get("qty")))
        mrp = max(0.0, _parse_float(row.get("mrp")))
        line_value = round(qty * mrp, 2)

        match_res = match_batch(batch_raw, alerts, near_limit=3)
        m_status = match_res["match_status"]
        best = match_res["best_match"]

        if m_status == "EXACT" and best:
            audit_status = "EXACT_RECALL"
            recalled_count += 1
            quarantined_units += qty
            total_inr_at_risk += line_value
            alert = best["alert"]
            explanation = explain_alert(alert)
            act_info = explanation["act_info"]
        elif m_status == "NEAR_MATCH" and best:
            audit_status = "NEAR_MATCH_REVIEW"
            near_match_count += 1
            quarantined_units += qty
            total_inr_at_risk += line_value
            alert = best["alert"]
            explanation = explain_alert(alert)
            act_info = explanation["act_info"]
        else:
            audit_status = "NOT_REPORTED"
            not_reported_count += 1
            alert = None
            explanation = None
            act_info = None

        audited_rows.append(
            {
                "row_no": row.get("row_no"),
                "batch_no_raw": batch_raw,
                "batch_no_norm": batch_norm,
                "product": row.get("product") or (alert["brand_name"] if alert else ""),
                "manufacturer": row.get("manufacturer") or (alert["manufacturer"] if alert else ""),
                "exp": row.get("exp") or "",
                "qty": qty,
                "mrp": round(mrp, 2),
                "line_value_inr": line_value,
                "audit_status": audit_status,
                "similarity": best["similarity"] if best else None,
                "char_diff": best["char_diff"] if best else [],
                "matched_alert": alert,
                "act_section": act_info["section"] if act_info else None,
                "act_color": act_info["color"] if act_info else None,
                "explanation": explanation,
            }
        )

    return {
        "summary": {
            "rows_audited": len(audited_rows),
            "recalled_count": recalled_count,
            "near_match_count": near_match_count,
            "not_reported_count": not_reported_count,
            "quarantined_units": quarantined_units,
            "total_inr_at_risk": round(total_inr_at_risk, 2),
            "act_mapping": ACT_MAPPING,
        },
        "rows": audited_rows,
    }
