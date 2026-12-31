"""Generate realistic demo assets (blister foil PNG, invoice CSV & PNG, QR payloads) and PWA icons."""

from __future__ import annotations

import csv
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from backend.config import DEMO_ASSETS_DIR, FRONTEND_DIR


def _load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        r"C:\Windows\Fonts\consolab.ttf" if bold else r"C:\Windows\Fonts\consola.ttf",
        r"C:\Windows\Fonts\arialbd.ttf" if bold else r"C:\Windows\Fonts\arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf" if bold else "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    for path in candidates:
        if Path(path).is_file():
            try:
                return ImageFont.truetype(path, size=size)
            except Exception:
                continue
    return ImageFont.load_default()


def generate_blister_foil_png(out_path: Path) -> None:
    """Create metallic glare gradient blister-foil image with embossed-style batch text."""
    w, h = 920, 420
    img = Image.new("RGB", (w, h), (188, 194, 200))
    draw = ImageDraw.Draw(img)

    # Diagonal metallic sheen + strong specular glare band across batch stamp
    for x in range(w):
        for y in range(0, h, 2):
            base = 175 + int(32 * ((x / w) - 0.5))
            glare = max(0, 75 - abs(int((x * 0.55 + y * 0.85) - 470)) // 2)
            val = min(252, max(120, base + glare))
            draw.line([(x, y), (x, min(h - 1, y + 1))], fill=(val, val + 2 if val < 252 else 255, val + 3 if val < 252 else 255))

    # Blister pocket indentations
    for cx in (140, 390, 640):
        draw.rounded_rectangle([cx - 85, 34, cx + 85, 170], radius=28, outline=(120, 128, 136), width=3, fill=(210, 215, 220))

    font_hdr = _load_font(22, bold=True)
    font_stamp = _load_font(34, bold=True)
    font_small = _load_font(20, bold=False)

    draw.text((48, 195), "PANDOM-SR 40  |  PANTOPRAZOLE + DOMPERIDONE", fill=(70, 80, 90), font=font_hdr)
    # Embossed shadow + foreground highlight simulating low-contrast foil stamp under glare
    draw.text((52, 248), "B.NO: DEM0-P4O1   MFG 03/2025   EXP 02/2027", fill=(238, 242, 245), font=font_stamp)
    draw.text((50, 246), "B.NO: DEM0-P4O1   MFG 03/2025   EXP 02/2027", fill=(62, 68, 76), font=font_stamp)
    draw.text((50, 312), "ALT STRIP SAMPLE: BT-26K409   MRP Rs.148.00/10TABS", fill=(80, 88, 96), font=font_small)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path, format="PNG")


def generate_invoice_csv(out_path: Path) -> None:
    """Create Rule 65 sample pharmacy purchase invoice CSV."""
    rows = [
        ["batch", "product", "manufacturer", "exp", "qty", "mrp"],
        ["56002222", "Aspirin-325 Tablets IP", "Regional Formulations Pvt. Ltd.", "2026-12", "24", "18.50"],
        ["DEMO-P401", "PanDom-SR 40 Capsules", "Kavach Demo Labs Pvt. Ltd.", "2027-02", "15", "148.00"],
        ["BT-26K409", "ZithroKure-500 Tablets", "Sharda Biopharma Pvt. Ltd.", "2027-06", "12", "119.00"],
        ["SAFE-1042A", "Metformin 500 mg SR", "Apex Generics India", "2027-11", "40", "42.00"],
        ["SAFE-2088M", "Amlodipine 5 mg Tablets", "Suncrest Remedies", "2028-01", "30", "56.00"],
        ["SAFE-3319C", "Vitamin D3 60000 IU", "NutriCare Pharma", "2027-09", "20", "132.00"],
    ]
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerows(rows)


def generate_invoice_png(out_path: Path) -> None:
    """Create clean printable pharmacy tax invoice PNG for OCR testing."""
    w, h = 1100, 620
    img = Image.new("RGB", (w, h), (252, 251, 248))
    draw = ImageDraw.Draw(img)

    font_title = _load_font(28, bold=True)
    font_sub = _load_font(18, bold=False)
    font_row = _load_font(19, bold=False)
    font_bold = _load_font(19, bold=True)

    draw.rectangle([0, 0, w, 82], fill=(15, 91, 86))
    draw.text((36, 22), "BHARAT PHARMA DISTRIBUTORS — TAX INVOICE (RULE 65)", fill=(255, 255, 255), font=font_title)
    draw.text((36, 100), "Buyer: JanAushadhi & Retail Chemist   |   Inv No: INV-2026-4418   |   Date: 2026-10-28", fill=(20, 33, 43), font=font_sub)

    draw.line([(36, 140), (w - 36, 140)], fill=(20, 33, 43), width=2)
    draw.text((40, 152), "BATCH       PRODUCT                     EXP      QTY   MRP", fill=(20, 33, 43), font=font_bold)
    draw.line([(36, 184), (w - 36, 184)], fill=(120, 125, 130), width=1)

    lines = [
        "56002222    Aspirin-325 Tablets IP      2026-12  24    18.50",
        "DEMO-P401   PanDom-SR 40 Capsules       2027-02  15    148.00",
        "BT-26K409   ZithroKure-500 Tablets      2027-06  12    119.00",
        "SAFE-1042A  Metformin 500 mg SR         2027-11  40    42.00",
        "SAFE-2088M  Amlodipine 5 mg Tablets     2028-01  30    56.00",
    ]
    y = 204
    for ln in lines:
        draw.text((40, y), ln, fill=(20, 33, 43), font=font_row)
        y += 48

    draw.line([(36, y + 18), (w - 36, y + 18)], fill=(180, 180, 180), width=1)
    draw.text((40, y + 36), "Note: Synthetic sample invoice for DawaKavach Rule 65 OCR & CSV verification.", fill=(80, 90, 100), font=font_sub)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path, format="PNG")


def generate_carton_qr_payload_txt(out_path: Path) -> None:
    """Create sample 9-field GS1/structured QR payloads (consistent + mismatch test case)."""
    content = (
        "# DawaKavach Sample Top-Level Carton QR Payloads (G.S.R. 823(E) & G.S.R. 554(E))\n\n"
        "## 1. COMPLETE_9_FIELD_MATCHING_PAYLOAD (Use with Strip Batch: DEMO-P401, Expiry: 2027-02)\n"
        "(01)08901234567892(10)DEMO-P401(17)270200(11)250301(21)DKV-99881234|"
        "GENERIC:Pantoprazole 40 mg + Domperidone 30 mg SR|"
        "BRAND:PanDom-SR 40|"
        "MANUFACTURER:Kavach Demo Labs Pvt. Ltd., Haridwar, Uttarakhand|"
        "LICENSE_NO:UK/SC/P-2021/441\n\n"
        "## 2. MISMATCH_REPACKING_TEST_PAYLOAD (Use with Strip Batch: 56002222, Expiry: 2026-12 -> Triggers RED Alert)\n"
        "(01)08909876543210(10)ALT-9910X(17)280500(11)250601(21)DKV-55110022|"
        "GENERIC:Aspirin Tablets IP 325 mg|"
        "BRAND:Aspirin-325|"
        "MANUFACTURER:Regional Formulations Pvt. Ltd., Baddi, HP|"
        "LICENSE_NO:HP/MNB/18/219\n"
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(content, encoding="utf-8")


def generate_pwa_icons(icons_dir: Path) -> None:
    """Generate crisp clinical-teal shield emblem PNGs (192x192, 512x512) and favicon.svg."""
    icons_dir.mkdir(parents=True, exist_ok=True)

    for size in (192, 512):
        img = Image.new("RGBA", (size, size), (246, 243, 236, 255))
        draw = ImageDraw.Draw(img)

        pad = int(size * 0.08)
        # Rounded teal background tile
        draw.rounded_rectangle(
            [pad, pad, size - pad, size - pad],
            radius=int(size * 0.2),
            fill=(15, 91, 86, 255),
        )
        # Shield polygon in warm paper (#F6F3EC) with ink outline (#14212B)
        cx = size / 2
        top = size * 0.20
        mid = size * 0.56
        bot = size * 0.82
        left = size * 0.25
        right = size * 0.75
        shield = [
            (cx, top),
            (right, size * 0.29),
            (right * 0.96 + size * 0.01, mid),
            (cx, bot),
            (left * 1.04 - size * 0.01, mid),
            (left, size * 0.29),
        ]
        draw.polygon(shield, fill=(246, 243, 236, 255), outline=(20, 33, 43, 255))

        # Medical cross inside shield in clinical teal
        bar_w = size * 0.085
        bar_len = size * 0.24
        cy = size * 0.49
        draw.rounded_rectangle(
            [cx - bar_w / 2, cy - bar_len / 2, cx + bar_w / 2, cy + bar_len / 2],
            radius=max(2, int(size * 0.02)),
            fill=(15, 91, 86, 255),
        )
        draw.rounded_rectangle(
            [cx - bar_len / 2, cy - bar_w / 2, cx + bar_len / 2, cy + bar_w / 2],
            radius=max(2, int(size * 0.02)),
            fill=(15, 91, 86, 255),
        )
        img.save(icons_dir / f"icon-{size}.png", format="PNG")

    svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect x="4" y="4" width="56" height="56" rx="14" fill="#0F5B56"/>
  <path d="M32 12 L49 18 V35 C49 45 41 51 32 54 C23 51 15 45 15 35 V18 Z" fill="#F6F3EC" stroke="#14212B" stroke-width="2"/>
  <rect x="29" y="23" width="6" height="18" rx="1.5" fill="#0F5B56"/>
  <rect x="23" y="29" width="18" height="6" rx="1.5" fill="#0F5B56"/>
</svg>
"""
    (icons_dir / "favicon.svg").write_text(svg, encoding="utf-8")


def generate_all() -> dict[str, str]:
    """Generate all demo assets and PWA icons."""
    foil_path = DEMO_ASSETS_DIR / "sample_blister_foil.png"
    csv_path = DEMO_ASSETS_DIR / "sample_invoice.csv"
    inv_png_path = DEMO_ASSETS_DIR / "sample_invoice.png"
    qr_path = DEMO_ASSETS_DIR / "sample_carton_qr_payload.txt"
    icons_dir = FRONTEND_DIR / "icons"

    generate_blister_foil_png(foil_path)
    generate_invoice_csv(csv_path)
    generate_invoice_png(inv_png_path)
    generate_carton_qr_payload_txt(qr_path)
    generate_pwa_icons(icons_dir)

    return {
        "sample_blister_foil": str(foil_path),
        "sample_invoice_csv": str(csv_path),
        "sample_invoice_png": str(inv_png_path),
        "sample_carton_qr_payload": str(qr_path),
        "icons_dir": str(icons_dir),
    }


if __name__ == "__main__":
    res = generate_all()
    print("Generated DawaKavach demo assets & icons:", json.dumps(res, indent=2))
