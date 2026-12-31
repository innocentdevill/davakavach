/**
 * Bilingual (EN + HI) failure-test glossary and Drugs & Cosmetics Act, 1940 statutory mapper.
 */

export const ACT_MAPPING = {
  NSQ: {
    category: "NSQ",
    section: "Section 16",
    section_hi: "धारा 16",
    title_en: "Not of Standard Quality (NSQ)",
    title_hi: "मानक गुणवत्ता के अनुरूप नहीं (NSQ)",
    color: "amber",
    hex: "#D97706",
    description_en:
      "Failed prescribed pharmacopoeial quality or strength standards under Section 16 of the Drugs & Cosmetics Act, 1940.",
    description_hi:
      "औषधि एवं प्रसाधन सामग्री अधिनियम, 1940 की धारा 16 के तहत निर्धारित मानक गुणवत्ता परीक्षण में विफल।",
  },
  MISBRANDED: {
    category: "MISBRANDED",
    section: "Section 17",
    section_hi: "धारा 17",
    title_en: "Misbranded Drug",
    title_hi: "मिथ्याछाप / भ्रामक लेबल वाली दवा",
    color: "orange",
    hex: "#EA580C",
    description_en:
      "False, misleading, or incomplete labeling or packaging claims under Section 17 of the Drugs & Cosmetics Act, 1940.",
    description_hi:
      "औषधि एवं प्रसाधन सामग्री अधिनियम, 1940 की धारा 17 के तहत भ्रामक, गलत या अधूरे लेबल वाली दवा।",
  },
  SPURIOUS: {
    category: "SPURIOUS",
    section: "Section 17B",
    section_hi: "धारा 17B",
    title_en: "Spurious Drug",
    title_hi: "नकली / मिलावटी दवा (Spurious)",
    color: "red",
    hex: "#DC2626",
    description_en:
      "Imitation, substituted, or counterfeit product purporting to be another manufacturer's drug under Section 17B of the Drugs & Cosmetics Act, 1940.",
    description_hi:
      "औषधि एवं प्रसाधन सामग्री अधिनियम, 1940 की धारा 17B के तहत नकली या प्रतिस्थापित दवा।",
  },
  NOT_REPORTED: {
    category: "NOT_REPORTED",
    section: "Not Reported",
    section_hi: "रिपोर्ट नहीं",
    title_en: "Not Reported in Alert Lists (Not Proof of Safety)",
    title_hi: "अलर्ट सूची में नहीं (सुरक्षा का प्रमाण नहीं)",
    color: "slate",
    hex: "#475569",
    description_en:
      "Not present in current CDSCO/State Drug Lab snapshots. Absence is NOT proof of safety or quality.",
    description_hi:
      "वर्तमान अलर्ट सूची में नहीं है। सूची में न होना दवा की सुरक्षा का प्रमाण नहीं है।",
  },
};

export const STATUTORY_DISCLAIMER_EN =
  "Statutory Disclaimer: Absence of a batch from CDSCO or State Drug Lab alert lists is NOT proof of safety, efficacy, or quality.";
export const STATUTORY_DISCLAIMER_HI =
  "वैधानिक अस्वीकरण: CDSCO या राज्य औषधि प्रयोगशाला की अलर्ट सूची में किसी बैच का न होना उसकी सुरक्षा, प्रभावशीलता या गुणवत्ता का प्रमाण नहीं है।";

export const FAILURE_GLOSSARY = [
  {
    key: "dissolution",
    keywords: ["dissolution", "disintegration", "release"],
    term_en: "Dissolution / Disintegration",
    term_hi: "घुलनशीलता / विघटन परीक्षण (Dissolution)",
    severity: "HIGH",
    plain_en:
      "The tablet or capsule did not dissolve at the required speed in lab fluid, so the body may absorb too little medicine or absorb it too late.",
    plain_hi:
      "टैबलेट या कैप्सूल लैब परीक्षण में तय समय पर ठीक से नहीं घुला; इससे शरीर को पूरी या समय पर दवा नहीं मिल पाती।",
  },
  {
    key: "assay",
    keywords: ["assay", "potency", "content", "strength"],
    term_en: "Assay (Active Ingredient Strength)",
    term_hi: "सक्रिय तत्व मात्रा / प्रभाव क्षमता (Assay)",
    severity: "HIGH",
    plain_en:
      "The active medicine quantity per dose was outside the prescribed pharmacopoeial limit (under-potent or over-potent).",
    plain_hi:
      "प्रति खुराक मुख्य दवा की मात्रा निर्धारित मानक से कम या अधिक पाई गई है, जिससे इलाज बेअसर या हानिकारक हो सकता है।",
  },
  {
    key: "sterility",
    keywords: ["sterility", "microbial", "fungal", "bacterial growth"],
    term_en: "Sterility",
    term_hi: "रोगाणुहीनता परीक्षण (Sterility)",
    severity: "CRITICAL",
    plain_en:
      "Microbial or fungal contamination was found in a product meant to be sterile (such as injections or eye drops), risking severe infection.",
    plain_hi:
      "इंजेक्शन या आई-ड्रॉप जैसी जीवाणुरहित दवा में सूक्ष्मजीव या फफूंद पाए गए हैं, जिससे गंभीर संक्रमण का खतरा रहता है।",
  },
  {
    key: "endotoxin",
    keywords: ["endotoxin", "pyrogen", "bet"],
    term_en: "Bacterial Endotoxin / Pyrogen",
    term_hi: "बैक्टीरियल एंडोटॉक्सिन / ज्वरकारी तत्व (Endotoxin)",
    severity: "CRITICAL",
    plain_en:
      "Toxic bacterial byproducts were detected above safe limits; injectable batches failing this test can cause high fever or shock.",
    plain_hi:
      "इंजेक्शन में हानिकारक बैक्टीरियल विषाक्त तत्व सुरक्षित सीमा से अधिक पाए गए, जिनसे तेज बुखार या गंभीर रिएक्शन हो सकता है।",
  },
  {
    key: "uniformity",
    keywords: ["uniformity", "weight variation", "content uniformity"],
    term_en: "Uniformity of Weight / Content",
    term_hi: "वजन और मात्रा की एकरूपता (Uniformity)",
    severity: "MEDIUM",
    plain_en:
      "Individual tablets or sachets in the same batch carry inconsistent medicine amounts, causing unpredictable dosing.",
    plain_hi:
      "एक ही बैच की अलग-अलग गोलियों या पैकेट में दवा की मात्रा समान नहीं है, जिससे खुराक असमान हो सकती है।",
  },
  {
    key: "clarity",
    keywords: ["clarity", "particulate", "foreign matter", "visible particles"],
    term_en: "Clarity / Particulate Matter",
    term_hi: "स्पष्टता एवं अवांछित कण (Clarity / Particulate)",
    severity: "HIGH",
    plain_en:
      "Floating fibers, glass/rubber specks, or cloudiness were observed in a liquid medicine or injection.",
    plain_hi:
      "तरल दवा या इंजेक्शन में तैरते हुए कण, रेशे या धुंधलापन पाया गया है।",
  },
  {
    key: "pH",
    keywords: ["ph", "acidity", "alkalinity"],
    term_en: "pH (Acidity / Alkalinity Balance)",
    term_hi: "पीएच संतुलन — अम्लता/क्षारीयता (pH)",
    severity: "MEDIUM",
    plain_en:
      "The liquid's acidity/alkalinity drifted outside safe pharmacopoeial bounds, which can degrade the drug or irritate tissue.",
    plain_hi:
      "दवा की अम्लता या क्षारीयता (pH) तय सीमा से बाहर है, जिससे दवा खराब हो सकती है या शरीर में जलन हो सकती है।",
  },
  {
    key: "appearance",
    keywords: ["appearance", "description", "discoloration", "capping", "cracking"],
    term_en: "Appearance / Physical Description",
    term_hi: "बाहरी बनावट एवं रंग-रूप (Appearance)",
    severity: "MEDIUM",
    plain_en:
      "Visible defects such as discoloration, crumbling, leaking capsules, or label/packaging anomalies were noted.",
    plain_hi:
      "दवा के रंग में बदलाव, टूट-फूट, सीलन, रिसाव या पैकेजिंग/लेबल में स्पष्ट गड़बड़ी पाई गई है।",
  },
];

export const ACTION_STEPS_EN = [
  "Stop consuming or dispensing this batch immediately.",
  "Quarantine remaining strips/bottles separately from active household or pharmacy stock.",
  "Preserve the strip/carton and purchase bill/tax invoice as statutory evidence.",
  "Consult your prescribing doctor or qualified pharmacist before switching to an alternate batch.",
  "Report the batch to your State Drugs Controller or CDSCO and prepare a Rule 65 quarantine memo.",
];

export const ACTION_STEPS_HI = [
  "इस बैच की दवा का सेवन या बिक्री तुरंत बंद करें।",
  "बची हुई स्ट्रिप/बोतलों को घर की या दुकान की अन्य दवाओं से अलग क्वारंटीन में रखें।",
  "सबूत के तौर पर दवा की स्ट्रिप/डिब्बा और खरीद बिल सुरक्षित रखें।",
  "वैकल्पिक बैच शुरू करने से पहले अपने डॉक्टर या योग्य फार्मासिस्ट से सलाह लें।",
  "राज्य औषधि नियंत्रक या CDSCO को सूचित करें और नियम 65 क्वारंटीन मेमो तैयार करें।",
];

export function matchFailureTerms(failedTests) {
  if (!failedTests) return [];
  const text = String(failedTests).toLowerCase();
  const matched = [];
  for (const entry of FAILURE_GLOSSARY) {
    for (const kw of entry.keywords) {
      if (kw === "ph") {
        if (/\bph\b/.test(text)) {
          matched.push(entry);
          break;
        }
      } else if (text.includes(kw)) {
        matched.push(entry);
        break;
      }
    }
  }
  return matched;
}

export function explainAlert(alert) {
  const cat = String(alert?.category || "NSQ").toUpperCase();
  const actInfo = ACT_MAPPING[cat] || ACT_MAPPING.NSQ;
  const failedTests = alert?.failed_tests || "";
  const matchedTerms = matchFailureTerms(failedTests);

  const summaryEn = matchedTerms.length
    ? matchedTerms.map((t) => `${t.term_en}: ${t.plain_en}`).join(" ")
    : `Reported under ${actInfo.section} (${actInfo.title_en}) for: ${failedTests || "quality/labeling non-compliance"}.`;

  const summaryHi = matchedTerms.length
    ? matchedTerms.map((t) => `${t.term_hi}: ${t.plain_hi}`).join(" ")
    : `${actInfo.section_hi} (${actInfo.title_hi}) के अंतर्गत रिपोर्ट किया गया: ${failedTests || "गुणवत्ता/लेबलिंग मानक उल्लंघन"}।`;

  return {
    act_info: actInfo,
    matched_terms: matchedTerms,
    summary_en: summaryEn,
    summary_hi: summaryHi,
    action_steps_en: ACTION_STEPS_EN,
    action_steps_hi: ACTION_STEPS_HI,
  };
}

export function getGlossary() {
  return {
    terms: FAILURE_GLOSSARY,
    act_sections: [ACT_MAPPING.NSQ, ACT_MAPPING.MISBRANDED, ACT_MAPPING.SPURIOUS],
    statutory_disclaimer_en: STATUTORY_DISCLAIMER_EN,
    statutory_disclaimer_hi: STATUTORY_DISCLAIMER_HI,
  };
}
