"""Bilingual (EN + HI) failure-test glossary and statutory Drugs & Cosmetics Act translator."""

from __future__ import annotations

import re
from typing import Any

from backend.config import ACT_MAPPING

FAILURE_GLOSSARY: list[dict[str, Any]] = [
    {
        "key": "dissolution",
        "keywords": ["dissolution", "disintegration", "release"],
        "term_en": "Dissolution / Disintegration",
        "term_hi": "घुलनशीलता / विघटन परीक्षण (Dissolution)",
        "severity": "HIGH",
        "plain_en": "The tablet or capsule did not dissolve at the required speed in lab fluid, so the body may absorb too little medicine or absorb it too late.",
        "plain_hi": "टैबलेट या कैप्सूल लैब परीक्षण में तय समय पर ठीक से नहीं घुला; इससे शरीर को पूरी या समय पर दवा नहीं मिल पाती।",
    },
    {
        "key": "assay",
        "keywords": ["assay", "potency", "content", "strength"],
        "term_en": "Assay (Active Ingredient Strength)",
        "term_hi": "सक्रिय तत्व मात्रा / प्रभाव क्षमता (Assay)",
        "severity": "HIGH",
        "plain_en": "The active medicine quantity per dose was outside the prescribed pharmacopoeial limit (under-potent or over-potent).",
        "plain_hi": "प्रति खुराक मुख्य दवा की मात्रा निर्धारित मानक से कम या अधिक पाई गई है, जिससे इलाज बेअसर या हानिकारक हो सकता है।",
    },
    {
        "key": "sterility",
        "keywords": ["sterility", "microbial", "fungal", "bacterial growth"],
        "term_en": "Sterility",
        "term_hi": "रोगाणुहीनता परीक्षण (Sterility)",
        "severity": "CRITICAL",
        "plain_en": "Microbial or fungal contamination was found in a product meant to be sterile (such as injections or eye drops), risking severe infection.",
        "plain_hi": "इंजेक्शन या आई-ड्रॉप जैसी जीवाणुरहित दवा में सूक्ष्मजीव या फफूंद पाए गए हैं, जिससे गंभीर संक्रमण का खतरा रहता है।",
    },
    {
        "key": "endotoxin",
        "keywords": ["endotoxin", "pyrogen", "bet"],
        "term_en": "Bacterial Endotoxin / Pyrogen",
        "term_hi": "बैक्टीरियल एंडोटॉक्सिन / ज्वरकारी तत्व (Endotoxin)",
        "severity": "CRITICAL",
        "plain_en": "Toxic bacterial byproducts were detected above safe limits; injectable batches failing this test can cause high fever or shock.",
        "plain_hi": "इंजेक्शन में हानिकारक बैक्टीरियल विषाक्त तत्व (एंडोटॉक्सिन) सुरक्षित सीमा से अधिक पाए गए, जिनसे तेज बुखार या गंभीर रिएक्शन हो सकता है।",
    },
    {
        "key": "uniformity",
        "keywords": ["uniformity", "weight variation", "content uniformity"],
        "term_en": "Uniformity of Weight / Content",
        "term_hi": "वजन और मात्रा की एकरूपता (Uniformity)",
        "severity": "MEDIUM",
        "plain_en": "Individual tablets or sachets in the same batch carry inconsistent medicine amounts, causing unpredictable dosing.",
        "plain_hi": "एक ही बैच की अलग-अलग गोलियों या पैकेट में दवा की मात्रा समान नहीं है, जिससे खुराक असमान हो सकती है।",
    },
    {
        "key": "clarity",
        "keywords": ["clarity", "particulate", "foreign matter", "visible particles"],
        "term_en": "Clarity / Particulate Matter",
        "term_hi": "स्पष्टता एवं अवांछित कण (Clarity / Particulate)",
        "severity": "HIGH",
        "plain_en": "Floating fibers, glass/rubber specks, or cloudiness were observed in a liquid medicine or injection.",
        "plain_hi": "तरल दवा या इंजेक्शन में तैरते हुए कण, रेशे या धुंधलापन पाया गया है।",
    },
    {
        "key": "pH",
        "keywords": ["ph", "acidity", "alkalinity"],
        "term_en": "pH (Acidity / Alkalinity Balance)",
        "term_hi": "पीएच संतुलन — अम्लता/क्षारीयता (pH)",
        "severity": "MEDIUM",
        "plain_en": "The liquid's acidity/alkalinity drifted outside safe pharmacopoeial bounds, which can degrade the drug or irritate tissue.",
        "plain_hi": "दवा की अम्लता या क्षारीयता (pH) तय सीमा से बाहर है, जिससे दवा खराब हो सकती है या शरीर में जलन हो सकती है।",
    },
    {
        "key": "appearance",
        "keywords": ["appearance", "description", "discoloration", "capping", "cracking"],
        "term_en": "Appearance / Physical Description",
        "term_hi": "बाहरी बनावट एवं रंग-रूप (Appearance)",
        "severity": "MEDIUM",
        "plain_en": "Visible defects such as discoloration, crumbling, leaking capsules, or label/packaging anomalies were noted.",
        "plain_hi": "दवा के रंग में बदलाव, टूट-फूट, सीलन, रिसाव या पैकेजिंग/लेबल में स्पष्ट गड़बड़ी पाई गई है।",
    },
]

_ACTION_STEPS_EN = [
    "Stop consuming or dispensing this batch immediately.",
    "Quarantine remaining strips/bottles separately from active household or pharmacy stock.",
    "Preserve the strip/carton and purchase bill/tax invoice as statutory evidence.",
    "Consult your prescribing doctor or qualified pharmacist before switching to an alternate batch.",
    "Report the batch to your State Drugs Controller or CDSCO and request a replacement/return memo.",
]

_ACTION_STEPS_HI = [
    "इस बैच की दवा का सेवन या बिक्री तुरंत बंद करें।",
    "बची हुई स्ट्रिप/बोतलों को घर की या दुकान की अन्य दवाओं से अलग क्वारंटीन में रखें।",
    "सबूत के तौर पर दवा की स्ट्रिप/डिब्बा और खरीद बिल सुरक्षित रखें।",
    "वैकल्पिक बैच शुरू करने से पहले अपने डॉक्टर या योग्य फार्मासिस्ट से सलाह लें।",
    "राज्य औषधि नियंत्रक (State Drugs Controller) या CDSCO को सूचित करें और रिटर्न/क्वारंटीन मेमो बनाएं।",
]


def get_glossary() -> dict[str, Any]:
    """Return full bilingual failure glossary and Act 1940 section mapping."""
    return {
        "terms": FAILURE_GLOSSARY,
        "act_sections": list(ACT_MAPPING.values()),
    }


def match_failure_terms(failed_tests: str | None) -> list[dict[str, Any]]:
    """Match a failed_tests string against the 8-term bilingual glossary."""
    if not failed_tests:
        return []
    text = failed_tests.lower()
    matched: list[dict[str, Any]] = []
    for entry in FAILURE_GLOSSARY:
        for kw in entry["keywords"]:
            if kw == "ph":
                if re.search(r"\bph\b", text):
                    matched.append(entry)
                    break
            elif kw in text:
                matched.append(entry)
                break
    return matched


def explain_alert(alert: dict[str, Any]) -> dict[str, Any]:
    """Build bilingual patient/chemist explanation and statutory context for an alert row."""
    category = (alert.get("category") or "NSQ").upper()
    act_info = ACT_MAPPING.get(category, ACT_MAPPING["NSQ"])
    failed_tests = alert.get("failed_tests") or ""
    matched_terms = match_failure_terms(failed_tests)

    if matched_terms:
        en_parts = [f"{t['term_en']}: {t['plain_en']}" for t in matched_terms]
        hi_parts = [f"{t['term_hi']}: {t['plain_hi']}" for t in matched_terms]
        summary_en = " ".join(en_parts)
        summary_hi = " ".join(hi_parts)
    else:
        summary_en = (
            f"Reported under {act_info['section']} ({act_info['title_en']}) for: "
            f"{failed_tests or 'quality/labeling non-compliance'}."
        )
        summary_hi = (
            f"{act_info['section_hi']} ({act_info['title_hi']}) के अंतर्गत रिपोर्ट किया गया: "
            f"{failed_tests or 'गुणवत्ता/लेबलिंग मानक उल्लंघन'}।"
        )

    return {
        "act_info": act_info,
        "matched_terms": matched_terms,
        "summary_en": summary_en,
        "summary_hi": summary_hi,
        "action_steps_en": _ACTION_STEPS_EN,
        "action_steps_hi": _ACTION_STEPS_HI,
    }
