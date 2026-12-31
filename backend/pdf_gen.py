"""ReportLab PDF generators and printable bilingual HTML memo for DawaKavach."""

from __future__ import annotations

import html
import io
import logging
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape as xml_escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from backend.config import ACT_MAPPING, STATUTORY_DISCLAIMER_EN, STATUTORY_DISCLAIMER_HI

logger = logging.getLogger(__name__)

_INK = colors.HexColor("#14212B")
_TEAL = colors.HexColor("#0F5B56")
_PAPER = colors.HexColor("#F6F3EC")
_BORDER = colors.HexColor("#D8D3C8")
_MUTED = colors.HexColor("#4B5563")

_BADGE_COLORS = {
    "amber": colors.HexColor("#D97706"),
    "orange": colors.HexColor("#EA580C"),
    "red": colors.HexColor("#DC2626"),
    "slate": colors.HexColor("#475569"),
}

_DEVANAGARI_FONT_NAME = "DawaDevanagari"
_FONT_INIT_DONE = False
_HAS_DEVANAGARI_FONT = False
_DETECTED_FONT_PATH: str | None = None

_FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansDevanagari-Regular.ttf",
    "/usr/share/fonts/truetype/dejavu/NotoSansDevanagari-Regular.ttf",
    "/usr/share/fonts/noto/NotoSansDevanagari-Regular.ttf",
    r"C:\Windows\Fonts\NotoSansDevanagari-Regular.ttf",
    r"C:\Windows\Fonts\mangal.ttf",
    "/System/Library/Fonts/Supplemental/DevanagariMT.ttf",
    "/Library/Fonts/NotoSansDevanagari-Regular.ttf",
]


def init_devanagari_font() -> tuple[bool, str | None]:
    """Locate and register a Devanagari TTF font with ReportLab if available."""
    global _FONT_INIT_DONE, _HAS_DEVANAGARI_FONT, _DETECTED_FONT_PATH
    if _FONT_INIT_DONE:
        return _HAS_DEVANAGARI_FONT, _DETECTED_FONT_PATH

    _FONT_INIT_DONE = True
    env_font = os.getenv("DAWAKAVACH_DEVANAGARI_FONT", "").strip()
    candidates = ([env_font] if env_font else []) + _FONT_CANDIDATES

    for path_str in candidates:
        p = Path(path_str)
        if p.is_file():
            try:
                pdfmetrics.registerFont(TTFont(_DEVANAGARI_FONT_NAME, str(p)))
                _HAS_DEVANAGARI_FONT = True
                _DETECTED_FONT_PATH = str(p)
                logger.info("Registered Devanagari PDF font: %s", p)
                return True, _DETECTED_FONT_PATH
            except Exception as exc:
                logger.warning("Failed to register Devanagari font %s: %s", p, exc)

    logger.warning(
        "No Devanagari TTF font (e.g., NotoSansDevanagari-Regular.ttf or mangal.ttf) found; "
        "PDF output will fall back to ASCII-safe English text for Hindi blocks."
    )
    return False, None


def _ist_utc_timestamp() -> str:
    now_utc = datetime.now(timezone.utc)
    now_ist = now_utc + timedelta(hours=5, minutes=30)
    return f"{now_ist.strftime('%Y-%m-%d %H:%M IST')} / {now_utc.strftime('%Y-%m-%d %H:%M UTC')}"


def _safe_p(text: Any) -> str:
    """XML-escape arbitrary user/CSV/QR text for safe insertion into ReportLab Paragraph."""
    return xml_escape(str(text or ""))


def _hi_span(hi_text: str, ascii_fallback: str = "") -> str:
    """Render Hindi text in Devanagari font if registered, otherwise ASCII-safe fallback."""
    has_font, _ = init_devanagari_font()
    if has_font:
        return f'<font name="{_DEVANAGARI_FONT_NAME}">{_safe_p(hi_text)}</font>'
    if ascii_fallback:
        return _safe_p(ascii_fallback)
    return _safe_p(hi_text.encode("ascii", "ignore").decode("ascii").strip() or "[Hindi text omitted: font unavailable]")


def _styles() -> dict[str, ParagraphStyle]:
    base = getSampleStyleSheet()
    return {
        "title": ParagraphStyle(
            "DKTitle", parent=base["Heading1"], fontName="Helvetica-Bold", fontSize=16, leading=20, textColor=_INK
        ),
        "subtitle": ParagraphStyle(
            "DKSubtitle", parent=base["Normal"], fontName="Helvetica", fontSize=9.5, leading=13, textColor=_MUTED
        ),
        "h2": ParagraphStyle(
            "DKH2", parent=base["Heading2"], fontName="Helvetica-Bold", fontSize=11.5, leading=15, textColor=_TEAL, spaceBefore=6, spaceAfter=4
        ),
        "body": ParagraphStyle(
            "DKBody", parent=base["Normal"], fontName="Helvetica", fontSize=9.5, leading=13.5, textColor=_INK
        ),
        "small": ParagraphStyle(
            "DKSmall", parent=base["Normal"], fontName="Helvetica", fontSize=8.2, leading=11.5, textColor=_MUTED
        ),
        "cell": ParagraphStyle(
            "DKCell", parent=base["Normal"], fontName="Helvetica", fontSize=8.2, leading=11, textColor=_INK
        ),
        "cell_bold": ParagraphStyle(
            "DKCellBold", parent=base["Normal"], fontName="Helvetica-Bold", fontSize=8.2, leading=11, textColor=colors.white
        ),
    }


def _header_banner(styles: dict[str, ParagraphStyle], title_en: str, title_hi: str, snapshot_version: int | str) -> Table:
    brand_p = Paragraph(
        f"<b>DawaKavach</b> | {_hi_span('दवा कवच', 'DawaKavach')}<br/>"
        f"<font size='8.5'>{_safe_p(title_en)}</font>",
        ParagraphStyle("HDR", fontName="Helvetica-Bold", fontSize=13, leading=16, textColor=colors.white),
    )
    meta_p = Paragraph(
        f"Snapshot: <b>v{_safe_p(snapshot_version)}</b><br/>"
        f"<font size='8'>{_safe_p(_ist_utc_timestamp())}</font>",
        ParagraphStyle("HDRR", fontName="Helvetica", fontSize=8.5, leading=12, textColor=colors.white, alignment=2),
    )
    tbl = Table([[brand_p, meta_p]], colWidths=[112 * mm, 68 * mm])
    tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), _TEAL),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 10),
                ("RIGHTPADDING", (0, 0), (-1, -1), 10),
                ("TOPPADDING", (0, 0), (-1, -1), 8),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    return tbl


def build_quarantine_slip_pdf(payload: dict[str, Any]) -> bytes:
    """Build formal Rule 65 Quarantine & Return Memo PDF."""
    init_devanagari_font()
    styles = _styles()
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=15 * mm,
        rightMargin=15 * mm,
        topMargin=14 * mm,
        bottomMargin=14 * mm,
        title="DawaKavach Rule 65 Quarantine & Return Slip",
    )

    shop_name = payload.get("shop_name") or "Retail / Hospital Pharmacy"
    supplier_name = payload.get("supplier_name") or "Wholesale Distributor / Stockist"
    invoice_no = payload.get("invoice_no") or "N/A"
    invoice_date = payload.get("invoice_date") or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    snapshot_version = payload.get("snapshot_version") or 1
    rows = payload.get("rows") or payload.get("items") or []

    story: list[Any] = [
        _header_banner(styles, "Rule 65 Quarantine & Return Memo (Drugs Rules, 1945)", "नियम 65 क्वारंटीन एवं रिटर्न मेमो", snapshot_version),
        Spacer(1, 6 * mm),
        Paragraph(
            f"<b>Pharmacy / Chemist:</b> {_safe_p(shop_name)} &nbsp;&nbsp;|&nbsp;&nbsp; "
            f"<b>Supplier:</b> {_safe_p(supplier_name)}<br/>"
            f"<b>Invoice / Bill Ref:</b> {_safe_p(invoice_no)} &nbsp;&nbsp;|&nbsp;&nbsp; "
            f"<b>Invoice Date:</b> {_safe_p(invoice_date)}",
            styles["body"],
        ),
        Spacer(1, 4 * mm),
        Paragraph(
            "Pursuant to <b>Rule 65 of the Drugs Rules, 1945</b> and the Drugs and Cosmetics Act, 1940, "
            "the batches listed below matched CDSCO/State Drug Lab NSQ, Misbranded, or Spurious recall alerts "
            "(or close OCR near-matches requiring physical check) and have been segregated from saleable stock.",
            styles["small"],
        ),
        Spacer(1, 4 * mm),
    ]

    table_data: list[list[Any]] = [
        [
            Paragraph("Batch", styles["cell_bold"]),
            Paragraph("Product / Manufacturer", styles["cell_bold"]),
            Paragraph("Act 1940", styles["cell_bold"]),
            Paragraph("Failed Test / Alert", styles["cell_bold"]),
            Paragraph("Qty", styles["cell_bold"]),
            Paragraph("MRP (INR)", styles["cell_bold"]),
            Paragraph("Value (INR)", styles["cell_bold"]),
        ]
    ]

    total_qty = 0
    total_val = 0.0
    for r in rows:
        alert = r.get("matched_alert") or {}
        cat = (alert.get("category") or r.get("category") or "NSQ").upper()
        act = ACT_MAPPING.get(cat, ACT_MAPPING["NSQ"])
        qty = int(r.get("qty") or 0)
        mrp = float(r.get("mrp") or 0.0)
        val = float(r.get("line_value_inr") if r.get("line_value_inr") is not None else round(qty * mrp, 2))
        total_qty += qty
        total_val += val

        batch_lbl = r.get("batch_no_raw") or r.get("batch") or alert.get("batch_no_raw") or "N/A"
        prod_lbl = r.get("product") or alert.get("brand_name") or alert.get("molecule") or "Unknown Product"
        mfr_lbl = r.get("manufacturer") or alert.get("manufacturer") or ""
        failed = alert.get("failed_tests") or r.get("failed_tests") or "Review Required"
        status_tag = r.get("audit_status") or "FLAGGED"

        table_data.append(
            [
                Paragraph(f"<b>{_safe_p(batch_lbl)}</b><br/><font size='7'>{_safe_p(status_tag)}</font>", styles["cell"]),
                Paragraph(f"{_safe_p(prod_lbl)}<br/><font size='7' color='#4B5563'>{_safe_p(mfr_lbl)}</font>", styles["cell"]),
                Paragraph(f"<b>{_safe_p(cat)}</b><br/>{_safe_p(act['section'])}", styles["cell"]),
                Paragraph(_safe_p(failed), styles["cell"]),
                Paragraph(_safe_p(qty), styles["cell"]),
                Paragraph(f"{mrp:.2f}", styles["cell"]),
                Paragraph(f"{val:.2f}", styles["cell"]),
            ]
        )

    if len(table_data) == 1:
        table_data.append(
            [
                Paragraph("None", styles["cell"]),
                Paragraph("No recalled batches included in payload.", styles["cell"]),
                Paragraph("-", styles["cell"]),
                Paragraph("-", styles["cell"]),
                Paragraph("0", styles["cell"]),
                Paragraph("0.00", styles["cell"]),
                Paragraph("0.00", styles["cell"]),
            ]
        )

    tbl = Table(table_data, colWidths=[24 * mm, 42 * mm, 22 * mm, 42 * mm, 12 * mm, 18 * mm, 20 * mm], repeatRows=1)
    tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), _INK),
                ("GRID", (0, 0), (-1, -1), 0.5, _BORDER),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, _PAPER]),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.append(tbl)
    story.append(Spacer(1, 5 * mm))

    story.append(
        Paragraph(
            f"<b>Total Quarantined Units:</b> {total_qty} &nbsp;&nbsp;|&nbsp;&nbsp; "
            f"<b>Total INR Value at Risk / Credit Claim:</b> INR {total_val:,.2f}",
            styles["body"],
        )
    )
    story.append(Spacer(1, 8 * mm))

    sig_tbl = Table(
        [
            [
                Paragraph("____________________________<br/><b>Registered Pharmacist / Chemist</b><br/>License No. &amp; Stamp", styles["small"]),
                Paragraph("____________________________<br/><b>Distributor / Stockist Receiver</b><br/>Date &amp; Credit Note Ref", styles["small"]),
            ]
        ],
        colWidths=[90 * mm, 90 * mm],
    )
    sig_tbl.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP")]))
    story.append(sig_tbl)
    story.append(Spacer(1, 7 * mm))

    story.append(
        Paragraph(
            f"<b>Statutory Notice:</b> {_safe_p(STATUTORY_DISCLAIMER_EN)}<br/>"
            f"{_hi_span(STATUTORY_DISCLAIMER_HI, '')}",
            styles["small"],
        )
    )

    doc.build(story)
    return buf.getvalue()


def build_quarantine_html(payload: dict[str, Any]) -> str:
    """Build printable bilingual EN/HI Rule 65 quarantine memo HTML with @media print CSS."""
    shop_name = html.escape(str(payload.get("shop_name") or "Retail / Hospital Pharmacy"))
    supplier_name = html.escape(str(payload.get("supplier_name") or "Wholesale Distributor"))
    invoice_no = html.escape(str(payload.get("invoice_no") or "N/A"))
    invoice_date = html.escape(str(payload.get("invoice_date") or datetime.now(timezone.utc).strftime("%Y-%m-%d")))
    snapshot_version = html.escape(str(payload.get("snapshot_version") or 1))
    ts = html.escape(_ist_utc_timestamp())
    rows = payload.get("rows") or payload.get("items") or []

    rows_html: list[str] = []
    total_qty = 0
    total_val = 0.0
    for r in rows:
        alert = r.get("matched_alert") or {}
        cat = str(alert.get("category") or r.get("category") or "NSQ").upper()
        act = ACT_MAPPING.get(cat, ACT_MAPPING["NSQ"])
        qty = int(r.get("qty") or 0)
        mrp = float(r.get("mrp") or 0.0)
        val = float(r.get("line_value_inr") if r.get("line_value_inr") is not None else round(qty * mrp, 2))
        total_qty += qty
        total_val += val

        batch_lbl = html.escape(str(r.get("batch_no_raw") or r.get("batch") or alert.get("batch_no_raw") or "N/A"))
        prod_lbl = html.escape(str(r.get("product") or alert.get("brand_name") or alert.get("molecule") or "Unknown"))
        mfr_lbl = html.escape(str(r.get("manufacturer") or alert.get("manufacturer") or ""))
        failed = html.escape(str(alert.get("failed_tests") or r.get("failed_tests") or "Review Required"))
        status_tag = html.escape(str(r.get("audit_status") or "FLAGGED"))
        sec = html.escape(f"{cat} ({act['section']} / {act['section_hi']})")
        badge_bg = html.escape(act["hex"])

        rows_html.append(
            f"""
            <tr>
              <td><strong>{batch_lbl}</strong><div class="muted">{status_tag}</div></td>
              <td><strong>{prod_lbl}</strong><div class="muted">{mfr_lbl}</div></td>
              <td><span class="badge" style="background:{badge_bg}">{sec}</span></td>
              <td>{failed}</td>
              <td class="num">{qty}</td>
              <td class="num">{mrp:.2f}</td>
              <td class="num">{val:.2f}</td>
            </tr>
            """
        )

    if not rows_html:
        rows_html.append('<tr><td colspan="7">No flagged batches provided. / कोई संदिग्ध बैच नहीं।</td></tr>')

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>DawaKavach | दवा कवच — Rule 65 Quarantine Memo</title>
  <style>
    body {{
      font-family: system-ui, "Noto Sans", "Noto Sans Devanagari", "Nirmala UI", sans-serif;
      color: #14212B;
      background: #F6F3EC;
      margin: 0;
      padding: 24px;
    }}
    .sheet {{
      max-width: 920px;
      margin: 0 auto;
      background: #FFFFFF;
      border: 1px solid #D8D3C8;
      border-radius: 10px;
      overflow: hidden;
    }}
    .banner {{
      background: #0F5B56;
      color: #FFFFFF;
      padding: 16px 22px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
    }}
    .banner h1 {{ margin: 0; font-size: 20px; }}
    .banner .meta {{ text-align: right; font-size: 12px; opacity: 0.92; }}
    .content {{ padding: 20px 22px; }}
    .grid {{
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px 18px;
      font-size: 14px;
      margin-bottom: 14px;
      background: #FAF8F4;
      padding: 12px;
      border: 1px solid #E5E0D5;
      border-radius: 6px;
    }}
    table {{ width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }}
    th, td {{ border: 1px solid #D8D3C8; padding: 8px 10px; text-align: left; vertical-align: top; }}
    th {{ background: #14212B; color: #FFFFFF; }}
    .num {{ text-align: right; font-variant-numeric: tabular-nums; }}
    .muted {{ font-size: 11px; color: #52606D; margin-top: 2px; }}
    .badge {{
      display: inline-block;
      color: #FFFFFF;
      padding: 2px 7px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 600;
    }}
    .totals {{
      margin-top: 14px;
      padding: 10px 14px;
      background: #EEF6F5;
      border-left: 4px solid #0F5B56;
      font-weight: 600;
      font-size: 14px;
    }}
    .signs {{
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 24px;
      margin-top: 32px;
      font-size: 12px;
    }}
    .sign-line {{ border-top: 1px solid #14212B; padding-top: 6px; }}
    .disclaimer {{
      margin-top: 20px;
      font-size: 12px;
      color: #475569;
      border-top: 1px dashed #CBD5E1;
      padding-top: 10px;
    }}
    .print-bar {{ margin-bottom: 12px; text-align: right; }}
    .print-btn {{
      background: #0F5B56; color: #fff; border: 0; padding: 8px 14px; border-radius: 6px; cursor: pointer; font-weight: 600;
    }}
    @media print {{
      body {{ background: #FFFFFF; padding: 0; }}
      .sheet {{ border: 0; border-radius: 0; }}
      .print-bar {{ display: none; }}
    }}
  </style>
</head>
<body>
  <div class="print-bar">
    <button class="print-btn" onclick="window.print()">Print / Save PDF (प्रिंट करें)</button>
  </div>
  <div class="sheet">
    <div class="banner">
      <div>
        <h1>DawaKavach | दवा कवच</h1>
        <div>Rule 65 Quarantine &amp; Return Memo · नियम 65 क्वारंटीन एवं वापसी मेमो</div>
      </div>
      <div class="meta">
        <div>Snapshot v{snapshot_version}</div>
        <div>{ts}</div>
      </div>
    </div>
    <div class="content">
      <div class="grid">
        <div><strong>Pharmacy / दवा दुकान:</strong> {shop_name}</div>
        <div><strong>Distributor / सप्लायर:</strong> {supplier_name}</div>
        <div><strong>Invoice Ref / बिल नंबर:</strong> {invoice_no}</div>
        <div><strong>Invoice Date / बिल तिथि:</strong> {invoice_date}</div>
      </div>
      <p style="font-size:13px; margin: 6px 0;">
        Under <strong>Rule 65 (Drugs Rules, 1945)</strong> &amp; Drugs and Cosmetics Act, 1940, the batches below have been isolated from saleable inventory.<br/>
        <strong>नियम 65 (औषधि नियम, 1945)</strong> के तहत नीचे दिए गए बैच बिक्री स्टॉक से अलग (क्वारंटीन) कर दिए गए हैं।
      </p>
      <table>
        <thead>
          <tr>
            <th>Batch / बैच</th>
            <th>Product &amp; Manufacturer / दवा व निर्माता</th>
            <th>Act 1940 / धारा</th>
            <th>Failed Test / विफल परीक्षण</th>
            <th class="num">Qty</th>
            <th class="num">MRP ₹</th>
            <th class="num">Value ₹</th>
          </tr>
        </thead>
        <tbody>
          {''.join(rows_html)}
        </tbody>
      </table>
      <div class="totals">
        Total Quarantined Units (कुल क्वारंटीन इकाइयाँ): {total_qty} &nbsp;|&nbsp;
        Total Exposure / Credit Claim (कुल मूल्य): ₹ {total_val:,.2f}
      </div>
      <div class="signs">
        <div class="sign-line"><strong>Registered Pharmacist / पंजीकृत फार्मासिस्ट</strong><br/>Signature, License No. &amp; Stamp</div>
        <div class="sign-line"><strong>Distributor Receiver / वितरक प्रतिनिधि</strong><br/>Signature, Date &amp; Credit Note Ref</div>
      </div>
      <div class="disclaimer">
        <div>{html.escape(STATUTORY_DISCLAIMER_EN)}</div>
        <div>{html.escape(STATUTORY_DISCLAIMER_HI)}</div>
      </div>
    </div>
  </div>
</body>
</html>"""


def build_escalation_draft_pdf(payload: dict[str, Any]) -> bytes:
    """Build formal citizen/chemist regulatory escalation draft PDF to State Drugs Controller / CDSCO."""
    init_devanagari_font()
    styles = _styles()
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=16 * mm,
        rightMargin=16 * mm,
        topMargin=14 * mm,
        bottomMargin=14 * mm,
        title="DawaKavach Regulatory Escalation Draft",
    )

    alert = payload.get("alert") or {}
    explanation = payload.get("explanation") or {}
    act_info = explanation.get("act_info") or ACT_MAPPING.get((alert.get("category") or "NSQ").upper(), ACT_MAPPING["NSQ"])

    batch_no = payload.get("batch_no") or alert.get("batch_no_raw") or "UNKNOWN"
    brand_name = payload.get("brand_name") or alert.get("brand_name") or "N/A"
    molecule = payload.get("molecule") or alert.get("molecule") or "N/A"
    manufacturer = payload.get("manufacturer") or alert.get("manufacturer") or "N/A"
    mfg_exp = payload.get("mfg_exp") or alert.get("mfg_exp") or "N/A"
    state_ut = payload.get("state_ut") or alert.get("state_ut") or "State / UT Drug Control Authority"
    lab_source = alert.get("lab_source") or "CDSCO / State Drug Testing Laboratory"
    failed_tests = alert.get("failed_tests") or payload.get("failed_tests") or "Quality / Labelling Non-Compliance"
    reported_month = alert.get("reported_month") or "N/A"
    carton_mismatch_note = payload.get("carton_mismatch_note") or ""
    reporter_role = payload.get("reporter_role") or "Citizen / Retail Chemist"
    purchase_note = payload.get("purchase_note") or "Original strip/carton and purchase invoice preserved for Drug Inspector inspection."
    snapshot_version = payload.get("snapshot_version") or 1

    summary_en = explanation.get("summary_en") or f"Failed test(s): {failed_tests}"
    summary_hi = explanation.get("summary_hi") or ""

    story: list[Any] = [
        _header_banner(styles, "Regulatory Escalation Draft — Drugs & Cosmetics Act, 1940", "नियामक शिकायत प्रारूप", snapshot_version),
        Spacer(1, 6 * mm),
        Paragraph(
            f"<b>To:</b><br/>"
            f"The State Drugs Controller ({_safe_p(state_ut)}) /<br/>"
            f"Central Drugs Standard Control Organisation (CDSCO), Zonal Office<br/>"
            f"<b>Submitted by:</b> {_safe_p(reporter_role)} (Zero-PII Draft — add your contact details before filing)",
            styles["body"],
        ),
        Spacer(1, 4 * mm),
        Paragraph(
            f"<b>Subject:</b> Intimation &amp; Quarantine Report regarding Suspected "
            f"<b>{_safe_p(act_info['category'])}</b> Batch <b>{_safe_p(batch_no)}</b> "
            f"under <b>{_safe_p(act_info['section'])}</b> of the Drugs and Cosmetics Act, 1940",
            styles["h2"],
        ),
        Spacer(1, 3 * mm),
    ]

    details_tbl = Table(
        [
            [Paragraph("Field", styles["cell_bold"]), Paragraph("Reported Details", styles["cell_bold"])],
            [Paragraph("Batch Number", styles["cell"]), Paragraph(f"<b>{_safe_p(batch_no)}</b>", styles["cell"])],
            [Paragraph("Brand / Molecule", styles["cell"]), Paragraph(f"{_safe_p(brand_name)} ({_safe_p(molecule)})", styles["cell"])],
            [Paragraph("Manufacturer", styles["cell"]), Paragraph(_safe_p(manufacturer), styles["cell"])],
            [Paragraph("Mfg / Expiry", styles["cell"]), Paragraph(_safe_p(mfg_exp), styles["cell"])],
            [Paragraph("Statutory Category", styles["cell"]), Paragraph(f"{_safe_p(act_info['category'])} — {_safe_p(act_info['section'])}", styles["cell"])],
            [Paragraph("Testing Lab / Month", styles["cell"]), Paragraph(f"{_safe_p(lab_source)} ({_safe_p(reported_month)})", styles["cell"])],
            [Paragraph("Failed Parameters", styles["cell"]), Paragraph(_safe_p(failed_tests), styles["cell"])],
        ],
        colWidths=[48 * mm, 130 * mm],
    )
    details_tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), _INK),
                ("GRID", (0, 0), (-1, -1), 0.5, _BORDER),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, _PAPER]),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.append(details_tbl)
    story.append(Spacer(1, 5 * mm))

    story.append(Paragraph("Clinical &amp; Statutory Explanation", styles["h2"]))
    story.append(Paragraph(_safe_p(summary_en), styles["body"]))
    if summary_hi:
        story.append(Spacer(1, 2 * mm))
        story.append(Paragraph(_hi_span(summary_hi, ""), styles["body"]))

    if carton_mismatch_note:
        story.append(Spacer(1, 4 * mm))
        story.append(Paragraph("Carton QR vs. Cut-Strip Cross-Check Findings", styles["h2"]))
        story.append(Paragraph(_safe_p(carton_mismatch_note), styles["body"]))

    story.append(Spacer(1, 4 * mm))
    story.append(Paragraph("Evidence Preservation &amp; Action Requested", styles["h2"]))
    story.append(
        Paragraph(
            f"1. {_safe_p(purchase_note)}<br/>"
            "2. Remaining stock/strips have been quarantined and withheld from consumption or retail sale.<br/>"
            "3. Kindly verify supply-chain provenance, initiate statutory recall/withdrawal if applicable, and advise on sample handover.",
            styles["body"],
        )
    )
    story.append(Spacer(1, 8 * mm))
    story.append(
        Paragraph(
            "_______________________________<br/>"
            "<b>Complainant / Pharmacist Signature &amp; Contact (fill prior to submission)</b>",
            styles["small"],
        )
    )
    story.append(Spacer(1, 6 * mm))
    story.append(
        Paragraph(
            f"<b>Statutory Notice:</b> {_safe_p(STATUTORY_DISCLAIMER_EN)}<br/>{_hi_span(STATUTORY_DISCLAIMER_HI, '')}",
            styles["small"],
        )
    )

    doc.build(story)
    return buf.getvalue()
