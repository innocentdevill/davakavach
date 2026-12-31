# DawaKavach (`दवा कवच`)

**Zero-GPU, privacy-preserving, retroactive medicine batch-recall shield for Indian households and retail chemists.**

Monitors medicine strips against monthly Not of Standard Quality (**NSQ — Section 16**), **Misbranded (Section 17)**, and **Spurious (Section 17B)** alerts issued by CDSCO and State Drug Testing Laboratories under the Drugs and Cosmetics Act, 1940.

> **Statutory Disclaimer:** Absence of a batch from CDSCO or State Drug Lab alert lists is **NOT** proof of safety, efficacy, or quality.

---

## Features

- **Zero-PII Local-First Medicine Box:** Stored in browser `localStorage`; only an anonymous `watch_id` UUID, normalized batch numbers, and optional anonymous VAPID Web Push keys sync with the server.
- **Glare-Resilient Blister Foil OCR (`backend/vision.py`):** OpenCV flat-field illumination division + CLAHE + bilateral denoising + `pytesseract` (with clean manual fallback if `tesseract-ocr` is not installed locally).
- **Weighted Damerau-Levenshtein Fuzzy Matcher (`backend/matcher.py`):** Catches embossed foil OCR confusion pairs (`O ↔ 0` cost `0.15`, `B ↔ 8` cost `0.20`, `I ↔ 1`, `S ↔ 5`, etc.) and returns character-level diffs.
- **G.S.R. 823(E) & G.S.R. 554(E) Carton QR & Cut-Strip Audit (`backend/carton_audit.py`):** Decodes QR images via OpenCV `QRCodeDetector`, validates all 9 mandatory fields, and flags GREEN / AMBER / RED carton-vs-strip mismatches.
- **Chemist Mode — Rule 65 Bulk Invoice Audit (`backend/invoice_audit.py`, `backend/pdf_gen.py`):** Screens CSV, pasted text, or invoice photos; computes INR exposure (`qty * mrp`); exports Rule 65 Quarantine & Return Slips (PDF + printable bilingual HTML) and State Drugs Controller Escalation Drafts (PDF).
- **Retroactive Late-State Simulation (`backend/sync_worker.py`):** Simulates a delayed Month+1 State Lab upload (`BT-26K409`, `DEMO-A14`) that flips previously `"NOT_REPORTED"` strips into active recalls and triggers anonymous VAPID push logs.

---

## Local Setup

1. **Create a Python 3.11+ environment and install dependencies:**
   ```bash
   python -m venv .venv
   # Windows PowerShell:
   .venv\Scripts\Activate.ps1
   # Linux/macOS:
   # source .venv/bin/activate

   pip install -r requirements.txt
   ```

2. **Optional — Install Tesseract OCR for automatic foil/invoice image text extraction:**
   - **Windows:** Install from UB-Mannheim Tesseract installer and ensure `tesseract.exe` is on `PATH` (or `C:\Program Files\Tesseract-OCR\tesseract.exe`).
   - **Ubuntu / Debian:** `sudo apt-get install tesseract-ocr tesseract-ocr-eng fonts-noto-core`
   - **macOS:** `brew install tesseract`
   *(If Tesseract is omitted, glare-suppressed image previews and manual/QR/CSV workflows still work cleanly.)*

3. **Generate demo assets & seed SQLite + FTS5 database:**
   ```bash
   python -m data.generate_demo_assets
   python -m data.seed_db
   ```

4. **Run the server:**
   ```bash
   uvicorn backend.main:app --host 0.0.0.0 --port 8000
   ```
   Open `http://127.0.0.1:8000/` in your browser.

5. **Run automated tests:**
   ```bash
   pytest tests/test_smoke.py -v
   ```

---

## Render Free-Tier Docker Deployment

1. Push this repository to GitHub and create a new **Web Service** on Render pointing to `render.yaml` (Docker runtime, `free` plan, health check `/api/health`).
2. **Ephemeral Disk Note:** Render's free tier wipes local files on redeploy/restart.
   - `runtime/alerts.db` automatically recreates and reseeds cleanly on startup.
   - Set `DAWAKAVACH_VAPID_PUBLIC_KEY` and `DAWAKAVACH_VAPID_PRIVATE_KEY` in Render environment variables so browser push subscriptions remain valid across restarts.

---

## 2-Minute Demo Script

1. **Scan Tab:** Click `56002222` (exact Aspirin seed reference) and `DEM0-P4O1` (shows `O↔0` weighted fuzzy match against `DEMO-P401` with character diff). Click **Run Sample Foil Image** to see OpenCV flat-field glare suppression.
2. **Carton QR Audit:** Click **Load Mismatch Sample (RED)** and observe the G.S.R. 823(E) 9-field checklist + RED Section 17/17B mismatch alert.
3. **Medicine Box Tab:** Click **Add BT-26K409** and **Add DEMO-A14** (both show `NOT_REPORTED`), then click **Simulate Late State Alert (Month+1)** to watch both flip retroactively to recalled status. Click **Reset Simulation** to restore baseline v1.
4. **Invoice Audit Tab:** Click **Load & Audit Sample CSV** to inspect INR exposure and download the Rule 65 Quarantine Slip PDF or printable bilingual HTML memo.
5. **Alert Explorer & Radar Tabs:** Search with FTS5, explore the 8-term bilingual glossary, and review state delay metrics & snapshot/push logs.
