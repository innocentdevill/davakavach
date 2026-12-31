# DawaKavach (`दवा कवच`) — 100% JavaScript + Vercel PWA

**Zero-GPU, zero-Python, privacy-preserving retroactive medicine batch-recall shield for Indian households and retail chemists.**

Monitors medicine strips against monthly Not of Standard Quality (**NSQ — Section 16**), **Misbranded (Section 17)**, and **Spurious (Section 17B)** alerts issued by CDSCO and State Drug Testing Laboratories under the Drugs and Cosmetics Act, 1940.

> **Statutory Disclaimer:** Absence of a batch from CDSCO or State Drug Lab alert lists is **NOT** proof of safety, efficacy, or quality.

---

## Architecture Highlights (Vercel + Pure JS)

1. **Dual-Mode Storage (`public/lib/storage.js` + `api/_lib/store.js`):**
   - **Zero-DB Default Mode:** Works out of the box on Vercel with zero setup. Bundles `data/seed_cdsco_alerts.json`, `data/late_state_batch.json`, and `data/state_delay_stats.json`, while persisting the Medicine Box, language toggle, and Month+1 simulation state locally in `localStorage`.
   - **Persistent Cloud Mode (Optional):** Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in Vercel Environment Variables to persist `nsq_alerts`, `snapshots`, `diff_log`, `watch_subs`, `push_events`, and `state_delay_stats` in Turso (`@libsql/client`).
2. **HTML-First Bilingual Print Engine + English PDF Export (`public/lib/memo_gen.js`):**
   - Primary Rule 65 Quarantine Return Slip and Regulatory Escalation Draft render in HTML with `Noto Sans Devanagari` and `@media print` so Hindi conjuncts shape cleanly in browser Print-to-PDF.
   - Secondary English/ASCII `.pdf` binary export powered by `pdf-lib`.
3. **100% On-Device `<canvas>` Vision & Lazy WASM OCR (`public/lib/vision.js`):**
   - Strip and QR images are processed locally inside browser `<canvas>` (downscaled to `<= 1400px`, flat-field illumination division + contrast stretch + sharpen) and **never leave the device**.
   - `jsQR` decodes carton QR codes locally; `tesseract.js` v5 is lazy-loaded on demand and cached in `sw.js`.
4. **Automated CDSCO Sync (`.github/workflows/sync-cdsco.yml`):**
   - Runs `scripts/sync_cdsco.mjs` via GitHub Actions cron to update `data/seed_cdsco_alerts.json` safely with offline fallback and trigger clean Vercel redeploys.

---

## Local Development & Verification

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Generate demo assets & PWA icons:**
   ```bash
   node scripts/generate_demo_assets.mjs
   ```

3. **Run automated test suite:**
   ```bash
   node --test tests/smoke.test.mjs
   ```

4. **Serve locally with Vercel CLI:**
   ```bash
   npx vercel dev
   ```
   Open `http://localhost:3000/`.

---

## Step-by-Step Vercel Deployment

1. **Push this repository to GitHub:**
   ```bash
   git add .
   git commit -m "DawaKavach JS + Vercel PWA"
   git push -u origin main
   ```
2. **Import in Vercel:**
   - Go to [vercel.com/new](https://vercel.com/new) and import your GitHub repository.
   - Vercel automatically detects `vercel.json` (`outputDirectory: "public"`, Node.js Serverless Functions in `api/*.js`). No custom build command is required.
3. **Configure Optional Environment Variables in Vercel Project Settings:**
   - `CDSCO_PUBLIC_NSQ_URL` (default: `https://cdscoonline.gov.in/CDSCO/viewPublicNSQDrug`)
   - `VAPID_SUBJECT` (default: `mailto:alerts@dawakavach.local`)
   - `VAPID_PUBLIC_KEY` & `VAPID_PRIVATE_KEY` *(optional; set for persistent Web Push on HTTPS)*
   - `TURSO_DATABASE_URL` & `TURSO_AUTH_TOKEN` *(optional; leave unset for Zero-DB default mode)*
4. **Deploy:** Click **Deploy**.
5. **Automatic Weekly CDSCO Sync:** GitHub Actions workflow `.github/workflows/sync-cdsco.yml` runs every Monday (`02:30 UTC`) or on manual `workflow_dispatch`, safely updating `data/seed_cdsco_alerts.json` and triggering a fresh Vercel build.
