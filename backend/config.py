"""Configuration and statutory constants for DawaKavach."""

from __future__ import annotations

import os
from pathlib import Path

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

ROOT_DIR = Path(__file__).resolve().parent.parent


def _resolve_runtime_dir() -> Path:
    raw = os.getenv("DAWAKAVACH_RUNTIME_DIR", "").strip()
    if not raw:
        return (ROOT_DIR / "runtime").resolve()
    p = Path(raw)
    if not p.is_absolute():
        p = ROOT_DIR / p
    return p.resolve()


RUNTIME_DIR = _resolve_runtime_dir()
RUNTIME_DIR.mkdir(parents=True, exist_ok=True)

DB_PATH = RUNTIME_DIR / "alerts.db"
VAPID_KEYS_PATH = RUNTIME_DIR / "vapid_keys.json"

FRONTEND_DIR = ROOT_DIR / "frontend"
DATA_DIR = ROOT_DIR / "data"
DEMO_ASSETS_DIR = ROOT_DIR / "demo_assets"

PORT = int(os.getenv("PORT", "8000"))
VAPID_SUBJECT = os.getenv("DAWAKAVACH_VAPID_SUBJECT", "mailto:alerts@dawakavach.local").strip()
VAPID_PUBLIC_KEY = os.getenv("DAWAKAVACH_VAPID_PUBLIC_KEY", "").strip()
VAPID_PRIVATE_KEY = os.getenv("DAWAKAVACH_VAPID_PRIVATE_KEY", "").strip()

_raw_cors = os.getenv("DAWAKAVACH_CORS_ORIGINS", "*").strip()
CORS_ORIGINS = [o.strip() for o in _raw_cors.split(",") if o.strip()] or ["*"]

CDSCO_PUBLIC_NSQ_URL = os.getenv(
    "DAWAKAVACH_CDSCO_URL",
    "https://cdscoonline.gov.in/CDSCO/viewPublicNSQDrug",
).strip()

# Upload & free-tier safety limits
MAX_IMAGE_BYTES = 8 * 1024 * 1024   # 8 MB
MAX_CSV_BYTES = 2 * 1024 * 1024     # 2 MB
MAX_INVOICE_ROWS = 2000
MAX_IMAGE_EDGE = 1600

# Statutory mapping — Drugs and Cosmetics Act, 1940
ACT_MAPPING = {
    "NSQ": {
        "category": "NSQ",
        "section": "Section 16",
        "section_hi": "धारा 16",
        "title_en": "Not of Standard Quality (NSQ)",
        "title_hi": "मानक गुणवत्ता के अनुरूप नहीं (NSQ)",
        "color": "amber",
        "hex": "#D97706",
        "description_en": "Failed prescribed pharmacopoeial quality or strength standards under Section 16 of the Drugs & Cosmetics Act, 1940.",
        "description_hi": "औषधि एवं प्रसाधन सामग्री अधिनियम, 1940 की धारा 16 के तहत निर्धारित मानक गुणवत्ता या शक्ति परीक्षण में विफल।",
    },
    "MISBRANDED": {
        "category": "MISBRANDED",
        "section": "Section 17",
        "section_hi": "धारा 17",
        "title_en": "Misbranded Drug",
        "title_hi": "मिथ्याछाप / भ्रामक लेबल वाली दवा",
        "color": "orange",
        "hex": "#EA580C",
        "description_en": "False, misleading, or incomplete labeling or packaging claims under Section 17 of the Drugs & Cosmetics Act, 1940.",
        "description_hi": "औषधि एवं प्रसाधन सामग्री अधिनियम, 1940 की धारा 17 के तहत भ्रामक, गलत या अधूरे लेबल वाली दवा।",
    },
    "SPURIOUS": {
        "category": "SPURIOUS",
        "section": "Section 17B",
        "section_hi": "धारा 17B",
        "title_en": "Spurious Drug",
        "title_hi": "नकली / मिलावटी दवा (Spurious)",
        "color": "red",
        "hex": "#DC2626",
        "description_en": "Imitation, substituted, or counterfeit product purporting to be another manufacturer's drug under Section 17B of the Drugs & Cosmetics Act, 1940.",
        "description_hi": "औषधि एवं प्रसाधन सामग्री अधिनियम, 1940 की धारा 17B के तहत नकली, प्रतिस्थापित या किसी अन्य निर्माता के नाम से बेची गई दवा।",
    },
}

STATUTORY_DISCLAIMER_EN = (
    "Statutory Disclaimer: Absence of a batch from CDSCO or State Drug Lab alert lists "
    "is NOT proof of safety, efficacy, or quality."
)
STATUTORY_DISCLAIMER_HI = (
    "वैधानिक अस्वीकरण: CDSCO या राज्य औषधि प्रयोगशाला की अलर्ट सूची में किसी बैच का न होना "
    "उसकी सुरक्षा, प्रभावशीलता या गुणवत्ता का प्रमाण नहीं है।"
)
