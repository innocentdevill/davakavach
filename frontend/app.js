(() => {
  const LS_WATCH_ID = "dk_watch_id";
  const LS_BOX = "dk_medicine_box";
  const LS_LANG = "dk_lang";

  const state = {
    lang: localStorage.getItem(LS_LANG) || "BI",
    watchId: localStorage.getItem(LS_WATCH_ID) || generateWatchId(),
    medicineBox: loadMedicineBox(),
    lastAuditResult: null,
    snapshotVersion: 1,
    statsCache: null,
    glossaryCache: null,
  };

  localStorage.setItem(LS_WATCH_ID, state.watchId);

  function generateWatchId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "dk-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now().toString(36);
  }

  function loadMedicineBox() {
    try {
      const raw = localStorage.getItem(LS_BOX);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_e) {
      return [];
    }
  }

  function saveMedicineBox(items) {
    state.medicineBox = items;
    localStorage.setItem(LS_BOX, JSON.stringify(items));
    updateBoxCountPill();
  }

  function normalizeClientBatch(raw) {
    return String(raw || "")
      .trim()
      .replace(/^(?:BATCH\s*(?:NO\.?|NUMBER)?|B\.?\s*NO\.?|BNO|LOT\s*(?:NO\.?)?)[:.\-\s#]+/i, "")
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase();
  }

  function esc(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function bi(en, hi) {
    if (state.lang === "EN") return en;
    if (state.lang === "HI") return hi || en;
    return hi && hi !== en ? `${en} · ${hi}` : en;
  }

  function showToast(msg) {
    const host = document.getElementById("toast-container");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    host.appendChild(el);
    setTimeout(() => el.remove(), 3800);
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, opts);
    const contentType = res.headers.get("content-type") || "";
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      if (contentType.includes("application/json")) {
        const err = await res.json().catch(() => ({}));
        detail = err.detail || err.error || detail;
      }
      throw new Error(detail);
    }
    return res.json();
  }

  // -------------------- Language Toggle & Network Status --------------------

  function applyLanguage(lang) {
    state.lang = lang;
    localStorage.setItem(LS_LANG, lang);
    document.querySelectorAll(".lang-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.lang === lang);
    });
    document.querySelectorAll("[data-bi]").forEach((el) => {
      const key = lang === "EN" ? "en" : lang === "HI" ? "hi" : "bi";
      const val = el.dataset[key] || el.dataset.bi;
      if (val) el.textContent = val;
    });
    const disc = document.getElementById("disclaimer-text");
    if (lang === "EN") {
      disc.innerHTML =
        "<strong>Statutory Disclaimer:</strong> Absence of a batch from CDSCO/State Drug Lab alert lists is <strong>NOT</strong> proof of safety or quality.";
    } else if (lang === "HI") {
      disc.innerHTML =
        "<strong>वैधानिक अस्वीकरण:</strong> CDSCO या राज्य औषधि प्रयोगशाला की अलर्ट सूची में किसी बैच का न होना सुरक्षा या गुणवत्ता का प्रमाण <strong>नहीं</strong> है।";
    } else {
      disc.innerHTML =
        "<strong>Statutory Disclaimer:</strong> Absence of a batch from CDSCO/State Drug Lab alert lists is <strong>NOT</strong> proof of safety or quality. · " +
        "<strong>वैधानिक अस्वीकरण:</strong> अलर्ट सूची में बैच का न होना सुरक्षा या गुणवत्ता का प्रमाण नहीं है।";
    }
    if (state.glossaryCache) renderGlossary(state.glossaryCache);
  }

  function updateOnlineBadge() {
    const badge = document.getElementById("network-badge");
    const online = navigator.onLine;
    badge.textContent = online ? "Online" : "Offline (Local Cache)";
    badge.className = `status-pill ${online ? "online" : "offline"}`;
  }

  function updateBoxCountPill() {
    const pill = document.getElementById("box-count-pill");
    if (pill) pill.textContent = String(state.medicineBox.length);
  }

  // -------------------- Navigation --------------------

  function switchTab(tabId) {
    document.querySelectorAll(".nav-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tabId);
    });
    document.querySelectorAll(".tab-panel").forEach((p) => {
      p.classList.toggle("active", p.id === `tab-${tabId}`);
    });
    if (tabId === "medicine-box") renderMedicineBox();
    if (tabId === "alerts") {
      loadExplorerAlerts();
      loadGlossary();
    }
    if (tabId === "radar") loadRadar();
  }

  // -------------------- Shared Render Helpers --------------------

  function actColorClass(category) {
    if (category === "SPURIOUS") return "red";
    if (category === "MISBRANDED") return "orange";
    return "amber";
  }

  function renderCharDiff(diffOps) {
    if (!diffOps || !diffOps.length) return "";
    const cells = diffOps
      .map((op) => {
        const cls = op.op || "equal";
        const top = op.input_char || "∅";
        const bot = op.target_char || "∅";
        const sub = cls === "equal" ? "" : `<span class="char-sub">&rarr;${esc(bot)}</span>`;
        return `<span class="char-cell ${esc(cls)}" title="${esc(cls)} (cost ${op.cost})">${esc(top)}${sub}</span>`;
      })
      .join("");
    return `<div class="char-diff-strip" aria-label="Character Diff">${cells}</div>`;
  }

  function renderAlertCard(matchItem, rawQuery = "") {
    const alert = matchItem.alert || matchItem;
    const exp = matchItem.explanation || {};
    const act = exp.act_info || { section: "Section 16", section_hi: "धारा 16", color: actColorClass(alert.category) };
    const color = act.color || actColorClass(alert.category);
    const matchType = matchItem.match_type || "";
    const simPct = matchItem.similarity != null ? `${Math.round(matchItem.similarity * 100)}%` : "";

    const matchBadge =
      matchType === "EXACT"
        ? `<span class="badge-chip ${color}">EXACT MATCH</span>`
        : matchType === "NEAR_MATCH"
          ? `<span class="badge-chip amber">NEAR MATCH (${simPct})</span>`
          : "";

    const demoBadge = alert.is_demo ? `<span class="badge-chip">DEMO RECORD</span>` : `<span class="badge-chip teal">SEED REF</span>`;

    const summary =
      state.lang === "HI"
        ? exp.summary_hi || exp.summary_en || ""
        : state.lang === "EN"
          ? exp.summary_en || ""
          : `${exp.summary_en || ""}${exp.summary_hi ? `<br/><span class="muted">${esc(exp.summary_hi)}</span>` : ""}`;

    const encodedAlert = esc(JSON.stringify({ alert, explanation: exp }));

    return `
      <div class="result-card ${esc(color)}">
        <div class="result-top">
          <div>
            <strong>${esc(alert.brand_name)}</strong> — <span class="muted">${esc(alert.molecule)}</span><br/>
            <span class="muted">Batch: <code>${esc(alert.batch_no_raw)}</code> · ${esc(alert.mfg_exp)} · ${esc(alert.manufacturer)}</span>
          </div>
          <div class="btn-row">
            ${matchBadge}
            <span class="badge-chip ${esc(color)}">${esc(alert.category)} · ${esc(act.section)}</span>
            ${demoBadge}
          </div>
        </div>

        ${matchItem.char_diff && matchItem.char_diff.length ? renderCharDiff(matchItem.char_diff) : ""}

        <div class="mt-8">
          <strong>${bi("Failed Test", "विफल परीक्षण")}:</strong> ${esc(alert.failed_tests)}<br/>
          <span class="muted">${esc(alert.lab_source)} (${esc(alert.lab_type)} · ${esc(alert.state_ut)} · ${esc(alert.reported_month)})</span>
        </div>

        ${summary ? `<div class="mt-8">${summary}</div>` : ""}

        <div class="btn-row mt-12">
          <button type="button" class="btn sm primary save-to-box-btn" data-batch="${esc(rawQuery || alert.batch_no_raw)}" data-label="${esc(alert.brand_name)}">
            ${bi("Save to Medicine Box", "दवा पेटी में सहेजें")}
          </button>
          <button type="button" class="btn sm outline escalation-pdf-btn" data-payload="${encodedAlert}">
            ${bi("Download Escalation Draft (PDF)", "शिकायत प्रारूप (PDF)")}
          </button>
        </div>
      </div>
    `;
  }

  function renderNotReportedCard(queryRaw, queryNorm) {
    return `
      <div class="result-card slate">
        <div class="result-top">
          <div>
            <strong>${bi("Not Reported in Current Alert Snapshot", "वर्तमान अलर्ट सूची में रिपोर्ट नहीं")}</strong><br/>
            <span class="muted">Batch: <code>${esc(queryRaw)}</code> (Normalized: <code>${esc(queryNorm)}</code>)</span>
          </div>
          <span class="badge-chip">NOT REPORTED</span>
        </div>
        <p class="muted mt-8">
          ${bi(
            "Not listed in current CDSCO/State Lab snapshots. Remember: absence from alert lists is NOT proof of safety or quality.",
            "वर्तमान CDSCO/राज्य लैब सूची में नहीं मिला। याद रखें: अलर्ट सूची में न होना सुरक्षा का प्रमाण नहीं है।"
          )}
        </p>
        <div class="btn-row mt-8">
          <button type="button" class="btn sm primary save-to-box-btn" data-batch="${esc(queryRaw)}" data-label="Household Strip">
            ${bi("Save to Medicine Box for Retroactive Alerts", "भविष्य के अलर्ट के लिए पेटी में सहेजें")}
          </button>
        </div>
      </div>
    `;
  }

  // -------------------- Tab 1: Scan --------------------

  async function runBatchLookup(batchStr) {
    const host = document.getElementById("lookup-results");
    host.innerHTML = `<div class="empty-note">Checking CDSCO &amp; State Lab snapshots...</div>`;
    try {
      const data = await apiJson(`/api/lookup?batch=${encodeURIComponent(batchStr)}`);
      let html = "";
      if (data.exact_matches && data.exact_matches.length) {
        html += data.exact_matches.map((m) => renderAlertCard(m, data.query_raw)).join("");
      }
      if (data.near_matches && data.near_matches.length) {
        html += data.near_matches.map((m) => renderAlertCard(m, data.query_raw)).join("");
      }
      if (!html) {
        html = renderNotReportedCard(data.query_raw, data.query_norm);
      }
      host.innerHTML = html;
    } catch (err) {
      host.innerHTML = `<div class="result-card red">${esc(err.message)}</div>`;
    }
  }

  async function scanFoilBlob(blob, filename = "foil.png") {
    const host = document.getElementById("foil-results");
    host.innerHTML = `<div class="empty-note">Running OpenCV flat-field glare suppression + CLAHE...</div>`;
    const fd = new FormData();
    fd.append("file", blob, filename);
    try {
      const data = await apiJson("/api/scan/foil", { method: "POST", body: fd });
      let html = `
        <div class="result-card ${data.tesseract_available ? "teal" : "amber"}">
          <div class="result-top">
            <strong>${bi("Glare-Suppressed Foil Preview", "चमक-रहित फ़ॉइल प्रीव्यू")}</strong>
            <span class="badge-chip ${data.tesseract_available ? "teal" : "amber"}">
              ${data.tesseract_available ? "Tesseract OCR Active" : "Manual Fallback (No Tesseract)"}
            </span>
          </div>
          <p class="muted mt-8">${esc(data.confidence_note)}</p>
          ${data.install_hint ? `<p class="muted"><em>${esc(data.install_hint)}</em></p>` : ""}
          ${data.preview_image ? `<img src="${esc(data.preview_image)}" alt="Original vs Glare-Suppressed Foil" class="preview-img" />` : ""}
      `;

      if (data.candidates && data.candidates.length) {
        html += `<div class="chip-row mt-8"><span class="chip-label">Detected Candidates:</span>`;
        data.candidates.forEach((c) => {
          html += `<button type="button" class="demo-chip foil-cand-btn" data-batch="${esc(c)}">${esc(c)}</button>`;
        });
        html += `</div>`;
      }
      html += `</div>`;

      if (data.candidate_matches && data.candidate_matches.length) {
        for (const cm of data.candidate_matches) {
          if (cm.exact_matches && cm.exact_matches.length) {
            html += cm.exact_matches.map((m) => renderAlertCard(m, cm.query_raw)).join("");
          } else if (cm.near_matches && cm.near_matches.length) {
            html += cm.near_matches.map((m) => renderAlertCard(m, cm.query_raw)).join("");
          }
        }
      }
      host.innerHTML = html;
    } catch (err) {
      host.innerHTML = `<div class="result-card red">${esc(err.message)}</div>`;
    }
  }

  function renderGsrChecklist(parsedQr) {
    const gsr = parsedQr.gsr_compliance;
    const cls = gsr.is_complete ? "green" : "amber";
    const itemsHtml = gsr.checklist
      .map(
        (item) => `
        <div class="gsr-item ${item.present ? "ok" : "miss"}">
          <strong>${item.present ? "&#10003;" : "&#10007;"} ${esc(state.lang === "HI" ? item.label_hi : item.label_en)}</strong><br/>
          <span class="muted">${item.value ? esc(item.value) : "Missing"}</span>
        </div>
      `
      )
      .join("");
    return `
      <div class="result-card ${cls}">
        <div class="result-top">
          <strong>G.S.R. 823(E) &amp; 554(E) Top-Level QR Checklist</strong>
          <span class="badge-chip ${cls}">${gsr.present_count} / ${gsr.total_required} Fields</span>
        </div>
        <div class="gsr-grid">${itemsHtml}</div>
      </div>
    `;
  }

  async function runCartonParse() {
    const rawQr = document.getElementById("carton-qr-text").value.trim();
    const host = document.getElementById("carton-results");
    if (!rawQr) return showToast("Paste or decode a Carton QR payload first.");
    try {
      const data = await apiJson("/api/carton/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ raw_qr: rawQr }),
      });
      let html = renderGsrChecklist(data.parsed_qr);
      if (data.lookup && data.lookup.best_match) {
        html += renderAlertCard(data.lookup.best_match, data.parsed_qr.batch_no_raw || "");
      } else if (data.parsed_qr.batch_no_norm) {
        html += renderNotReportedCard(data.parsed_qr.batch_no_raw, data.parsed_qr.batch_no_norm);
      }
      host.innerHTML = html;
    } catch (err) {
      host.innerHTML = `<div class="result-card red">${esc(err.message)}</div>`;
    }
  }

  async function runCartonAudit() {
    const cartonQr = document.getElementById("carton-qr-text").value.trim();
    const stripBatch = document.getElementById("strip-batch-input").value.trim();
    const stripExp = document.getElementById("strip-exp-input").value.trim();
    const host = document.getElementById("carton-results");
    if (!cartonQr || !stripBatch) {
      return showToast("Provide both Carton QR payload and Cut-Strip Batch No.");
    }
    try {
      const data = await apiJson("/api/carton/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          carton_qr: cartonQr,
          batch_no: stripBatch,
          expiry: stripExp || null,
        }),
      });
      const vColor = data.verdict === "RED" ? "red" : data.verdict === "AMBER" ? "amber" : "green";
      const reasons = (state.lang === "HI" ? data.reasons_hi : data.reasons_en).map((r) => `<li>${esc(r)}</li>`).join("");
      const mismatchEscPayload = esc(
        JSON.stringify({
          batch_no: data.strip_batch_raw,
          failed_tests: data.reasons_en.join(" "),
          carton_mismatch_note: `Carton Batch: ${data.carton_batch_norm} vs Strip Batch: ${data.strip_batch_norm}; Expiry: ${data.carton_exp_normalized || "N/A"} vs ${data.strip_exp_normalized || "N/A"}.`,
          alert: (data.strip_lookup && data.strip_lookup.best_match && data.strip_lookup.best_match.alert) || { category: data.verdict === "RED" ? "SPURIOUS" : "MISBRANDED" },
        })
      );

      let html = `
        <div class="result-card ${vColor}">
          <div class="result-top">
            <strong>Carton vs. Cut-Strip Verdict: ${esc(data.verdict)}</strong>
            <span class="badge-chip ${vColor}">${esc(data.batch_comparison)}</span>
          </div>
          <p class="muted mt-8">
            Carton Batch: <code>${esc(data.carton_batch_norm || "N/A")}</code> vs Strip Batch: <code>${esc(data.strip_batch_norm || "N/A")}</code><br/>
            Carton Exp: <code>${esc(data.carton_exp_normalized || "N/A")}</code> vs Strip Exp: <code>${esc(data.strip_exp_normalized || "N/A")}</code>
          </p>
          ${renderCharDiff(data.batch_char_diff)}
          <ul class="mt-8">${reasons}</ul>
          <div class="btn-row mt-8">
            <button type="button" class="btn sm outline escalation-pdf-btn" data-payload="${mismatchEscPayload}">
              ${bi("Download Escalation Draft (PDF)", "शिकायत प्रारूप (PDF)")}
            </button>
          </div>
        </div>
      `;
      html += renderGsrChecklist(data.parsed_qr);
      if (data.strip_lookup && data.strip_lookup.best_match) {
        html += renderAlertCard(data.strip_lookup.best_match, data.strip_batch_raw);
      }
      host.innerHTML = html;
    } catch (err) {
      host.innerHTML = `<div class="result-card red">${esc(err.message)}</div>`;
    }
  }

  // -------------------- Tab 2: Medicine Box --------------------

  function addStripToBox(batchNo, label = "") {
    const norm = normalizeClientBatch(batchNo);
    if (!norm) return showToast("Enter a valid batch number.");
    const existing = state.medicineBox.find((x) => x.batch_no_norm === norm);
    if (existing) {
      if (label && !existing.label) existing.label = label;
      saveMedicineBox([...state.medicineBox]);
      showToast(`Batch ${norm} is already in your Medicine Box.`);
    } else {
      const next = [
        ...state.medicineBox,
        {
          batch_no: batchNo.trim(),
          batch_no_norm: norm,
          label: label.trim(),
          status: "NOT_REPORTED",
          best_match: null,
          added_at: new Date().toISOString(),
        },
      ];
      saveMedicineBox(next);
      showToast(`Saved ${batchNo.trim()} to local Medicine Box.`);
    }
    checkMedicineBoxNow();
  }

  async function checkMedicineBoxNow() {
    const listEl = document.getElementById("medicine-box-list");
    if (!state.medicineBox.length) {
      renderMedicineBox();
      return;
    }
    try {
      const data = await apiJson("/api/watch/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          watch_id: state.watchId,
          batches: state.medicineBox.map((b) => ({ batch_no: b.batch_no, label: b.label || "" })),
        }),
      });
      state.snapshotVersion = data.snapshot_version || state.snapshotVersion;
      document.getElementById("snapshot-pill").textContent = `Snapshot v${state.snapshotVersion}`;

      const byNorm = new Map(data.items.map((it) => [it.batch_no_norm, it]));
      const updated = state.medicineBox.map((b) => {
        const hit = byNorm.get(b.batch_no_norm);
        if (!hit) return b;
        return {
          ...b,
          status: hit.status,
          newly_flipped: hit.newly_flipped,
          best_match: hit.best_match,
        };
      });
      saveMedicineBox(updated);
      renderMedicineBox();
    } catch (err) {
      listEl.insertAdjacentHTML("afterbegin", `<div class="result-card red">${esc(err.message)}</div>`);
    }
  }

  function renderMedicineBox() {
    document.getElementById("watch-id-display").textContent = state.watchId;
    const host = document.getElementById("medicine-box-list");
    if (!state.medicineBox.length) {
      host.innerHTML = `<div class="empty-note">${bi(
        "Your local Medicine Box is empty. Add a strip above or click Quick-Add for BT-26K409 / DEMO-A14 to test retroactive alerts.",
        "आपकी स्थानीय दवा पेटी खाली है। ऊपर से बैच जोड़ें या BT-26K409 / DEMO-A14 बटन दबाएं।"
      )}</div>`;
      return;
    }

    host.innerHTML = state.medicineBox
      .map((item) => {
        const best = item.best_match;
        const alert = best && best.alert;
        const exp = best && best.explanation;
        const status = item.status || "NOT_REPORTED";
        const isFlagged = status === "RECALLED" || status === "NEAR_MATCH";
        const color = alert ? actColorClass(alert.category) : "slate";

        let detailsHtml = `<p class="muted mt-8">${bi(
          "Not reported in current alert snapshot. (Absence ≠ proof of safety)",
          "वर्तमान अलर्ट सूची में रिपोर्ट नहीं। (सूची में न होना सुरक्षा का प्रमाण नहीं है)"
        )}</p>`;

        let actionsHtml = "";
        if (isFlagged && alert) {
          const act = (exp && exp.act_info) || { section: "Section 16" };
          const summary = state.lang === "HI" ? exp.summary_hi : exp.summary_en;
          const escPayload = esc(JSON.stringify({ alert, explanation: exp }));
          const slipPayload = esc(
            JSON.stringify({
              shop_name: "Household / Retail Quarantine",
              supplier_name: alert.manufacturer,
              invoice_no: "SELF-BOX-" + item.batch_no_norm,
              snapshot_version: state.snapshotVersion,
              rows: [{ batch_no_raw: item.batch_no, product: alert.brand_name, manufacturer: alert.manufacturer, qty: 1, mrp: 0, audit_status: status, matched_alert: alert }],
            })
          );
          detailsHtml = `
            <div class="mt-8">
              <span class="badge-chip ${color}">${esc(alert.category)} · ${esc(act.section)}</span>
              ${item.newly_flipped ? `<span class="badge-chip red">RETROACTIVE ALERT TRIGGERED</span>` : ""}
              <div class="mt-8"><strong>${esc(alert.brand_name)}</strong> (${esc(alert.molecule)}) — ${esc(alert.lab_source)}</div>
              <div class="muted">${esc(summary || alert.failed_tests)}</div>
            </div>
          `;
          actionsHtml = `
            <button type="button" class="btn sm outline escalation-pdf-btn" data-payload="${escPayload}">Escalation Draft (PDF)</button>
            <button type="button" class="btn sm secondary slip-pdf-btn" data-payload="${slipPayload}">Quarantine Slip (PDF)</button>
          `;
        }

        return `
          <div class="result-card ${color}">
            <div class="result-top">
              <div>
                <strong><code>${esc(item.batch_no)}</code></strong>
                ${item.label ? ` · <span>${esc(item.label)}</span>` : ""}
              </div>
              <div class="btn-row">
                <span class="badge-chip ${isFlagged ? color : ""}">${esc(status)}</span>
                <button type="button" class="btn sm outline remove-box-btn" data-norm="${esc(item.batch_no_norm)}">Remove</button>
              </div>
            </div>
            ${detailsHtml}
            ${actionsHtml ? `<div class="btn-row mt-8">${actionsHtml}</div>` : ""}
          </div>
        `;
      })
      .join("");
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
    return outputArray;
  }

  async function enableAnonymousPush() {
    const banner = document.getElementById("push-status-banner");
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      banner.textContent = "PushManager is unavailable in this browser. Local watchlist checks and server push logs still work.";
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        banner.textContent = `Notification permission is '${perm}'. Enable notifications on localhost or HTTPS to receive browser popups.`;
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const { public_key } = await apiJson("/api/push/public-key");
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(public_key),
      });
      await apiJson("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          watch_id: state.watchId,
          subscription: sub.toJSON(),
          batches: state.medicineBox.map((b) => ({ batch_no: b.batch_no, label: b.label || "" })),
        }),
      });
      banner.textContent = "Anonymous VAPID Web Push subscribed! Future retroactive matches will trigger push notifications.";
      showToast("Anonymous Push Alerts enabled.");
    } catch (err) {
      banner.textContent = `Browser Push registration fallback (${err.message}). Note: production mobile browsers require HTTPS; localhost works directly.`;
    }
  }

  async function simulateLateStateAlert() {
    const simBanner = document.getElementById("box-simulation-banner");
    try {
      // Ensure local strips are synced before triggering sweep
      if (state.medicineBox.length) {
        await checkMedicineBoxNow();
      }
      const data = await apiJson("/api/simulate/late-state-alert", { method: "POST" });
      state.snapshotVersion = data.snapshot_version || 2;
      document.getElementById("snapshot-pill").textContent = `Snapshot v${state.snapshotVersion}`;

      const sweep = data.sweep || {};
      simBanner.innerHTML = `
        <div class="result-card red">
          <strong>Month+1 Delayed State Lab Simulation Applied (Snapshot v${esc(state.snapshotVersion)})</strong><br/>
          <span class="muted">
            Swept ${esc(sweep.swept_count || 0)} watched strip(s) · Flagged: ${esc(sweep.flagged_count || 0)} · Newly Flipped: ${esc(sweep.newly_flipped_count || 0)} · Push Events Recorded: ${esc((sweep.push_events || []).length)}
          </span>
        </div>
      `;
      await checkMedicineBoxNow();
      showToast("Simulated Month+1 State Lab alert applied!");
    } catch (err) {
      simBanner.innerHTML = `<div class="result-card red">${esc(err.message)}</div>`;
    }
  }

  async function resetSimulation() {
    const simBanner = document.getElementById("box-simulation-banner");
    try {
      await apiJson("/api/simulate/reset", { method: "POST" });
      state.snapshotVersion = 1;
      document.getElementById("snapshot-pill").textContent = "Snapshot v1";
      simBanner.innerHTML = `
        <div class="result-card slate">
          <strong>Simulation Reset to Baseline Snapshot v1</strong> — Delayed Month+1 State Lab records removed.
        </div>
      `;
      await checkMedicineBoxNow();
      showToast("Baseline snapshot v1 restored.");
    } catch (err) {
      simBanner.innerHTML = `<div class="result-card red">${esc(err.message)}</div>`;
    }
  }

  // -------------------- Tab 3: Invoice Audit --------------------

  function getSlipMeta() {
    return {
      shop_name: document.getElementById("slip-shop").value.trim() || "Retail / Hospital Pharmacy",
      supplier_name: document.getElementById("slip-supplier").value.trim() || "Wholesale Distributor",
      invoice_no: document.getElementById("slip-invno").value.trim() || "INV-2026-001",
      snapshot_version: state.snapshotVersion,
    };
  }

  function renderInvoiceAudit(data) {
    state.lastAuditResult = data;
    const host = document.getElementById("invoice-results");
    const s = data.summary || {};

    let extraBanner = "";
    if (data.message && !s.rows_audited) {
      extraBanner = `<div class="result-card amber mt-8"><strong>OCR Notice:</strong> ${esc(data.message)}</div>`;
    }
    if (data.preview_image) {
      extraBanner += `<img src="${esc(data.preview_image)}" alt="Invoice OCR Preview" class="preview-img" />`;
    }

    const rowsHtml = (data.rows || [])
      .map((r) => {
        const badgeCls =
          r.audit_status === "EXACT_RECALL"
            ? r.act_color || "red"
            : r.audit_status === "NEAR_MATCH_REVIEW"
              ? "amber"
              : "";
        return `
          <tr>
            <td><code>${esc(r.batch_no_raw)}</code></td>
            <td>${esc(r.product)}<div class="muted">${esc(r.manufacturer)}</div></td>
            <td>${esc(r.exp || "-")}</td>
            <td>${esc(r.qty)}</td>
            <td>&#8377; ${Number(r.mrp || 0).toFixed(2)}</td>
            <td>&#8377; ${Number(r.line_value_inr || 0).toFixed(2)}</td>
            <td><span class="badge-chip ${esc(badgeCls)}">${esc(r.audit_status)}${r.act_section ? ` · ${esc(r.act_section)}` : ""}</span></td>
          </tr>
        `;
      })
      .join("");

    host.innerHTML = `
      ${extraBanner}
      <div class="kpi-grid mt-12">
        <div class="kpi-box"><div class="kpi-val">${esc(s.rows_audited || 0)}</div><div class="kpi-lbl">Rows Audited</div></div>
        <div class="kpi-box"><div class="kpi-val">${esc(s.recalled_count || 0)}</div><div class="kpi-lbl">Exact Recalls</div></div>
        <div class="kpi-box"><div class="kpi-val">${esc(s.near_match_count || 0)}</div><div class="kpi-lbl">Near-Match Review</div></div>
        <div class="kpi-box"><div class="kpi-val">${esc(s.quarantined_units || 0)}</div><div class="kpi-lbl">Quarantined Units</div></div>
        <div class="kpi-box"><div class="kpi-val">&#8377; ${Number(s.total_inr_at_risk || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</div><div class="kpi-lbl">INR Value at Risk</div></div>
      </div>

      <div class="btn-row mt-12">
        <button type="button" id="download-slip-pdf-btn" class="btn primary">Rule 65 Quarantine Slip (PDF)</button>
        <button type="button" id="open-slip-html-btn" class="btn secondary">Printable Bilingual Memo (HTML)</button>
        <button type="button" id="download-inv-esc-btn" class="btn outline">Escalation Draft (PDF)</button>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Batch</th>
              <th>Product &amp; Manufacturer</th>
              <th>Exp</th>
              <th>Qty</th>
              <th>MRP</th>
              <th>Value</th>
              <th>Status / Act 1940</th>
            </tr>
          </thead>
          <tbody>${rowsHtml || '<tr><td colspan="7">No rows audited.</td></tr>'}</tbody>
        </table>
      </div>
    `;
  }

  async function downloadBinaryPost(url, payload, filename) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
  }

  // -------------------- Tab 4: Alert Explorer & Glossary --------------------

  async function loadExplorerAlerts() {
    const q = document.getElementById("explorer-q").value.trim();
    const category = document.getElementById("explorer-category").value;
    const labType = document.getElementById("explorer-lab-type").value;
    const st = document.getElementById("explorer-state").value;
    const month = document.getElementById("explorer-month").value;
    const includeDemo = document.getElementById("explorer-demo-toggle").checked;

    const params = new URLSearchParams({
      q,
      category,
      lab_type: labType,
      state: st,
      month,
      include_demo: String(includeDemo),
      limit: "100",
    });

    const listEl = document.getElementById("explorer-list");
    const metaEl = document.getElementById("explorer-meta");
    try {
      const data = await apiJson(`/api/alerts?${params.toString()}`);
      metaEl.textContent = `Showing ${data.items.length} of ${data.total} alert records.`;
      if (!data.items.length) {
        listEl.innerHTML = `<div class="empty-note">No alerts match the current search/filter criteria.</div>`;
        return;
      }
      listEl.innerHTML = data.items
        .map((it) => renderAlertCard({ alert: it, explanation: it.explanation }, it.batch_no_raw))
        .join("");
    } catch (err) {
      listEl.innerHTML = `<div class="result-card red">${esc(err.message)}</div>`;
    }
  }

  async function loadGlossary() {
    if (!state.glossaryCache) {
      state.glossaryCache = await apiJson("/api/glossary").catch(() => null);
    }
    if (state.glossaryCache) renderGlossary(state.glossaryCache);
  }

  function renderGlossary(data) {
    const grid = document.getElementById("glossary-grid");
    grid.innerHTML = (data.terms || [])
      .map((t) => {
        const title = state.lang === "HI" ? t.term_hi : t.term_en;
        const body =
          state.lang === "HI"
            ? t.plain_hi
            : state.lang === "EN"
              ? t.plain_en
              : `${t.plain_en}<br/><span class="muted">${esc(t.plain_hi)}</span>`;
        return `
          <div class="glossary-card">
            <div class="result-top">
              <strong>${esc(title)}</strong>
              <span class="badge-chip ${t.severity === "CRITICAL" ? "red" : "amber"}">${esc(t.severity)}</span>
            </div>
            <div class="mt-8" style="font-size:0.84rem">${body}</div>
          </div>
        `;
      })
      .join("");
  }

  // -------------------- Tab 5: Radar --------------------

  function populateFacetSelects(stats) {
    const stSel = document.getElementById("explorer-state");
    const moSel = document.getElementById("explorer-month");
    const curSt = stSel.value;
    const curMo = moSel.value;

    stSel.innerHTML = `<option value="">All States / UTs</option>` +
      (stats.facets?.states || []).map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
    moSel.innerHTML = `<option value="">All Months</option>` +
      (stats.facets?.months || []).map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join("");

    stSel.value = curSt;
    moSel.value = curMo;
  }

  function renderSvgBarChart(title, entries, palette) {
    const maxVal = Math.max(1, ...entries.map((e) => e.value));
    const width = 300;
    const barH = 22;
    const gap = 12;
    const height = entries.length * (barH + gap) + 32;

    const bars = entries
      .map((e, idx) => {
        const y = 26 + idx * (barH + gap);
        const w = Math.max(6, Math.round((e.value / maxVal) * 165));
        const fill = palette[e.label] || "#0F5B56";
        return `
          <text x="0" y="${y + 15}" font-size="11" font-weight="700" fill="#14212B">${esc(e.label)}</text>
          <rect x="95" y="${y}" width="${w}" height="${barH}" rx="4" fill="${fill}"></rect>
          <text x="${102 + w}" y="${y + 15}" font-size="11" font-weight="700" fill="#14212B">${e.value}</text>
        `;
      })
      .join("");

    return `
      <div>
        <div class="field-label">${esc(title)}</div>
        <svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="${esc(title)}">
          ${bars}
        </svg>
      </div>
    `;
  }

  async function loadRadar() {
    try {
      const stats = await apiJson("/api/stats");
      state.statsCache = stats;
      populateFacetSelects(stats);

      if (stats.latest_snapshot) {
        state.snapshotVersion = stats.latest_snapshot.version;
        document.getElementById("snapshot-pill").textContent = `Snapshot v${state.snapshotVersion}`;
      }

      document.getElementById("radar-delay-note").textContent = stats.state_delay_metric_note || "";

      // Delay bars
      const delays = stats.state_delay_stats || [];
      const maxDelay = Math.max(30, ...delays.map((d) => d.avg_delay_days));
      document.getElementById("radar-delay-bars").innerHTML = delays
        .map((d) => {
          const pct = Math.min(100, Math.round((d.avg_delay_days / maxDelay) * 100));
          return `
            <div>
              <div class="bar-row-head">
                <span>${esc(d.state_ut)} (${d.alert_count} alerts)</span>
                <span>${d.avg_delay_days}d avg · ${esc(d.risk_tier)}</span>
              </div>
              <div class="bar-track"><div class="bar-fill ${esc(d.risk_tier)}" style="width:${pct}%"></div></div>
            </div>
          `;
        })
        .join("");

      // SVG charts
      const labCounts = stats.lab_type_counts || {};
      const catCounts = stats.category_counts || {};
      document.getElementById("radar-svg-charts").innerHTML =
        renderSvgBarChart(
          "Central vs State Lab Alerts",
          [
            { label: "CENTRAL", value: labCounts.CENTRAL || 0 },
            { label: "STATE", value: labCounts.STATE || 0 },
          ],
          { CENTRAL: "#0F5B56", STATE: "#D97706" }
        ) +
        renderSvgBarChart(
          "Act 1940 Category Split",
          [
            { label: "NSQ", value: catCounts.NSQ || 0 },
            { label: "MISBRANDED", value: catCounts.MISBRANDED || 0 },
            { label: "SPURIOUS", value: catCounts.SPURIOUS || 0 },
          ],
          { NSQ: "#D97706", MISBRANDED: "#EA580C", SPURIOUS: "#DC2626" }
        );

      // Snapshots
      const snaps = stats.snapshots || [];
      document.getElementById("radar-snapshots").innerHTML = snaps
        .map(
          (sn) => `
          <div class="result-card slate mt-8">
            <strong>v${sn.version}: ${esc(sn.label)}</strong>
            <span class="badge-chip">${esc(sn.source_type)}</span><br/>
            <span class="muted">Records: ${sn.record_count} (+${sn.new_count} new) · ${esc(sn.created_at)}</span>
          </div>
        `
        )
        .join("");

      // Push events
      const events = stats.recent_push_events || [];
      document.getElementById("radar-push-events").innerHTML = events.length
        ? events
            .map(
              (ev) => `
            <div class="result-card slate mt-8">
              <strong>${esc(ev.event_type)}</strong> · <code>${esc(ev.batch_no_norm)}</code>
              <span class="badge-chip">${esc(ev.status)}</span><br/>
              <span class="muted">Watch: ${esc(ev.watch_id.slice(0, 12))}... · ${esc(ev.created_at)}</span>
            </div>
          `
            )
            .join("")
        : `<div class="empty-note">No anonymous push or sweep events logged yet.</div>`;
    } catch (err) {
      showToast(err.message);
    }
  }

  // -------------------- Event Delegation & Init --------------------

  function wireEvents() {
    window.addEventListener("online", updateOnlineBadge);
    window.addEventListener("offline", updateOnlineBadge);

    document.querySelectorAll(".lang-btn").forEach((btn) => {
      btn.addEventListener("click", () => applyLanguage(btn.dataset.lang));
    });

    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll(".subtab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".subtab-btn").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".subtab-panel").forEach((p) => p.classList.toggle("active", p.id === `subtab-${btn.dataset.subtab}`));
      });
    });

    document.getElementById("lookup-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const q = document.getElementById("lookup-input").value.trim();
      if (q) runBatchLookup(q);
    });

    document.querySelectorAll(".demo-chip[data-batch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.getElementById("lookup-input").value = btn.dataset.batch;
        runBatchLookup(btn.dataset.batch);
      });
    });

    document.getElementById("foil-file-input").addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (file) scanFoilBlob(file, file.name);
    });

    document.getElementById("test-sample-foil-btn").addEventListener("click", async () => {
      const res = await fetch("/demo_assets/sample_blister_foil.png");
      const blob = await res.blob();
      scanFoilBlob(blob, "sample_blister_foil.png");
    });

    document.getElementById("qr-file-input").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const fd = new FormData();
      fd.append("file", file, file.name);
      try {
        const data = await apiJson("/api/scan/qr-image", { method: "POST", body: fd });
        if (data.decoded) {
          document.getElementById("carton-qr-text").value = data.payload;
          runCartonParse();
        } else {
          document.getElementById("carton-results").innerHTML = `<div class="result-card amber">${esc(data.fallback_message)}</div>`;
        }
      } catch (err) {
        showToast(err.message);
      }
    });

    document.getElementById("load-qr-match-btn").addEventListener("click", () => {
      document.getElementById("carton-qr-text").value =
        "(01)08901234567892(10)DEMO-P401(17)270200(11)250301(21)DKV-99881234|" +
        "GENERIC:Pantoprazole 40 mg + Domperidone 30 mg SR|BRAND:PanDom-SR 40|" +
        "MANUFACTURER:Kavach Demo Labs Pvt. Ltd., Haridwar|LICENSE_NO:UK/SC/P-2021/441";
      document.getElementById("strip-batch-input").value = "DEMO-P401";
      document.getElementById("strip-exp-input").value = "2027-02";
      runCartonAudit();
    });

    document.getElementById("load-qr-mismatch-btn").addEventListener("click", () => {
      document.getElementById("carton-qr-text").value =
        "(01)08909876543210(10)ALT-9910X(17)280500(11)250601(21)DKV-55110022|" +
        "GENERIC:Aspirin Tablets IP 325 mg|BRAND:Aspirin-325|" +
        "MANUFACTURER:Regional Formulations Pvt. Ltd.|LICENSE_NO:HP/MNB/18/219";
      document.getElementById("strip-batch-input").value = "56002222";
      document.getElementById("strip-exp-input").value = "2026-12";
      runCartonAudit();
    });

    document.getElementById("parse-qr-btn").addEventListener("click", runCartonParse);
    document.getElementById("audit-carton-btn").addEventListener("click", runCartonAudit);

    // Medicine Box controls
    document.getElementById("add-box-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const b = document.getElementById("box-batch-input").value;
      const l = document.getElementById("box-label-input").value;
      addStripToBox(b, l);
      document.getElementById("box-batch-input").value = "";
      document.getElementById("box-label-input").value = "";
    });
    document.getElementById("quick-add-bt26").addEventListener("click", () => addStripToBox("BT-26K409", "ZithroKure-500 Demo Strip"));
    document.getElementById("quick-add-demoa14").addEventListener("click", () => addStripToBox("DEMO-A14", "AmoxiKid-125 Demo Syrup"));
    document.getElementById("check-box-btn").addEventListener("click", checkMedicineBoxNow);
    document.getElementById("enable-push-btn").addEventListener("click", enableAnonymousPush);
    document.getElementById("sim-late-btn").addEventListener("click", simulateLateStateAlert);
    document.getElementById("sim-reset-btn").addEventListener("click", resetSimulation);

    // Invoice Audit controls
    document.getElementById("invoice-csv-input").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const fd = new FormData();
      fd.append("file", file, file.name);
      try {
        renderInvoiceAudit(await apiJson("/api/invoice/audit-csv", { method: "POST", body: fd }));
      } catch (err) {
        showToast(err.message);
      }
    });

    document.getElementById("load-sample-csv-btn").addEventListener("click", async () => {
      try {
        const res = await fetch("/demo_assets/sample_invoice.csv");
        const blob = await res.blob();
        const fd = new FormData();
        fd.append("file", blob, "sample_invoice.csv");
        renderInvoiceAudit(await apiJson("/api/invoice/audit-csv", { method: "POST", body: fd }));
      } catch (err) {
        showToast(err.message);
      }
    });

    document.getElementById("audit-text-btn").addEventListener("click", async () => {
      const rawText = document.getElementById("invoice-text-input").value.trim();
      if (!rawText) return showToast("Paste invoice rows first.");
      try {
        renderInvoiceAudit(
          await apiJson("/api/invoice/audit-text", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ raw_text: rawText }),
          })
        );
      } catch (err) {
        showToast(err.message);
      }
    });

    document.getElementById("invoice-img-input").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const fd = new FormData();
      fd.append("file", file, file.name);
      try {
        renderInvoiceAudit(await apiJson("/api/invoice/audit-image", { method: "POST", body: fd }));
      } catch (err) {
        showToast(err.message);
      }
    });

    document.getElementById("test-sample-invoice-img-btn").addEventListener("click", async () => {
      try {
        const res = await fetch("/demo_assets/sample_invoice.png");
        const blob = await res.blob();
        const fd = new FormData();
        fd.append("file", blob, "sample_invoice.png");
        renderInvoiceAudit(await apiJson("/api/invoice/audit-image", { method: "POST", body: fd }));
      } catch (err) {
        showToast(err.message);
      }
    });

    // Explorer Filters
    ["explorer-q", "explorer-category", "explorer-lab-type", "explorer-state", "explorer-month", "explorer-demo-toggle"].forEach(
      (id) => {
        const el = document.getElementById(id);
        el.addEventListener(id === "explorer-q" ? "input" : "change", loadExplorerAlerts);
      }
    );

    // Delegated dynamic actions
    document.body.addEventListener("click", async (e) => {
      const saveBtn = e.target.closest(".save-to-box-btn");
      if (saveBtn) {
        addStripToBox(saveBtn.dataset.batch, saveBtn.dataset.label || "");
        return;
      }

      const removeBtn = e.target.closest(".remove-box-btn");
      if (removeBtn) {
        const norm = removeBtn.dataset.norm;
        saveMedicineBox(state.medicineBox.filter((b) => b.batch_no_norm !== norm));
        renderMedicineBox();
        return;
      }

      const candBtn = e.target.closest(".foil-cand-btn");
      if (candBtn) {
        document.getElementById("lookup-input").value = candBtn.dataset.batch;
        runBatchLookup(candBtn.dataset.batch);
        return;
      }

      const escBtn = e.target.closest(".escalation-pdf-btn");
      if (escBtn) {
        try {
          const payload = JSON.parse(escBtn.dataset.payload);
          payload.snapshot_version = state.snapshotVersion;
          await downloadBinaryPost("/api/pdf/escalation-draft", payload, "DawaKavach_Escalation_Draft.pdf");
        } catch (err) {
          showToast(err.message);
        }
        return;
      }

      const slipBtn = e.target.closest(".slip-pdf-btn");
      if (slipBtn) {
        try {
          const payload = JSON.parse(slipBtn.dataset.payload);
          await downloadBinaryPost("/api/pdf/quarantine-slip", payload, "DawaKavach_Rule65_Quarantine_Slip.pdf");
        } catch (err) {
          showToast(err.message);
        }
        return;
      }

      if (e.target.id === "download-slip-pdf-btn" && state.lastAuditResult) {
        const flagged = (state.lastAuditResult.rows || []).filter((r) => r.audit_status !== "NOT_REPORTED");
        const payload = { ...getSlipMeta(), rows: flagged.length ? flagged : state.lastAuditResult.rows };
        downloadBinaryPost("/api/pdf/quarantine-slip", payload, "DawaKavach_Rule65_Quarantine_Slip.pdf").catch((err) => showToast(err.message));
      }

      if (e.target.id === "open-slip-html-btn" && state.lastAuditResult) {
        const flagged = (state.lastAuditResult.rows || []).filter((r) => r.audit_status !== "NOT_REPORTED");
        const payload = { ...getSlipMeta(), rows: flagged.length ? flagged : state.lastAuditResult.rows };
        fetch("/api/pdf/quarantine-html", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })
          .then((r) => r.text())
          .then((html) => {
            const win = window.open("", "_blank");
            if (win) {
              win.document.open();
              win.document.write(html);
              win.document.close();
            }
          })
          .catch((err) => showToast(err.message));
      }

      if (e.target.id === "download-inv-esc-btn" && state.lastAuditResult) {
        const firstFlagged = (state.lastAuditResult.rows || []).find((r) => r.matched_alert);
        const payload = firstFlagged
          ? {
              batch_no: firstFlagged.batch_no_raw,
              alert: firstFlagged.matched_alert,
              explanation: firstFlagged.explanation || {},
              reporter_role: `${getSlipMeta().shop_name} (Chemist Mode)`,
              snapshot_version: state.snapshotVersion,
            }
          : { batch_no: "INVOICE-AUDIT", reporter_role: getSlipMeta().shop_name, snapshot_version: state.snapshotVersion };
        downloadBinaryPost("/api/pdf/escalation-draft", payload, "DawaKavach_Escalation_Draft.pdf").catch((err) => showToast(err.message));
      }
    });
  }

  async function init() {
    updateOnlineBadge();
    updateBoxCountPill();
    applyLanguage(state.lang);
    wireEvents();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    if (window.location.hash === "#medicine-box") {
      switchTab("medicine-box");
    }

    try {
      const stats = await apiJson("/api/stats");
      state.statsCache = stats;
      populateFacetSelects(stats);
      if (stats.latest_snapshot) {
        state.snapshotVersion = stats.latest_snapshot.version;
        document.getElementById("snapshot-pill").textContent = `Snapshot v${state.snapshotVersion}`;
      }
    } catch (_e) {
      // Offline or cold start
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
