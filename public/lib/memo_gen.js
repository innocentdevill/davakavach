/**
 * HTML-First Bilingual EN+HI Print Engine (primary for crisp Devanagari conjunct shaping)
 * plus English/ASCII pdf-lib binary export fallback.
 */

import { ACT_MAPPING, STATUTORY_DISCLAIMER_EN, STATUTORY_DISCLAIMER_HI } from "./translator.js";

export function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function asciiSafe(val) {
  return String(val ?? "")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function istUtcTimestamp() {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  const istStr = ist.toISOString().slice(0, 16).replace("T", " ") + " IST";
  const utcStr = now.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  return `${istStr} / ${utcStr}`;
}

export function buildQuarantineHtml(payload = {}) {
  const shopName = escapeHtml(payload.shop_name || "Retail / Hospital Pharmacy");
  const supplierName = escapeHtml(payload.supplier_name || "Wholesale Distributor / Stockist");
  const invoiceNo = escapeHtml(payload.invoice_no || "N/A");
  const invoiceDate = escapeHtml(payload.invoice_date || new Date().toISOString().slice(0, 10));
  const snapshotVersion = escapeHtml(payload.snapshot_version || 1);
  const ts = escapeHtml(istUtcTimestamp());
  const rows = payload.rows || payload.items || [];

  let totalQty = 0;
  let totalVal = 0;

  const rowsHtml = rows.map((r) => {
    const alert = r.matched_alert || {};
    const cat = String(alert.category || r.category || "NSQ").toUpperCase();
    const act = ACT_MAPPING[cat] || ACT_MAPPING.NSQ;
    const qty = Number.parseInt(r.qty ?? 0, 10) || 0;
    const mrp = Number.parseFloat(r.mrp ?? 0) || 0;
    const val = r.line_value_inr != null ? Number(r.line_value_inr) : Number((qty * mrp).toFixed(2));
    totalQty += qty;
    totalVal += val;

    const batchLbl = escapeHtml(r.batch_no_raw || r.batch || alert.batch_no_raw || "N/A");
    const prodLbl = escapeHtml(r.product || alert.brand_name || alert.molecule || "Unknown Product");
    const mfrLbl = escapeHtml(r.manufacturer || alert.manufacturer || "");
    const failed = escapeHtml(alert.failed_tests || r.failed_tests || "Review Required");
    const statusTag = escapeHtml(r.audit_status || "FLAGGED");
    const sec = escapeHtml(`${cat} (${act.section} / ${act.section_hi})`);
    const badgeBg = escapeHtml(act.hex);

    return `
      <tr>
        <td><strong>${batchLbl}</strong><div class="muted">${statusTag}</div></td>
        <td><strong>${prodLbl}</strong><div class="muted">${mfrLbl}</div></td>
        <td><span class="badge" style="background:${badgeBg}">${sec}</span></td>
        <td>${failed}</td>
        <td class="num">${qty}</td>
        <td class="num">${mrp.toFixed(2)}</td>
        <td class="num">${val.toFixed(2)}</td>
      </tr>
    `;
  });

  if (rowsHtml.length === 0) {
    rowsHtml.push('<tr><td colspan="7">No flagged batches provided. / कोई संदिग्ध बैच नहीं।</td></tr>');
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>DawaKavach | दवा कवच — Rule 65 Quarantine Memo</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;600;700&display=swap" rel="stylesheet" />
  <style>
    body { font-family: system-ui, "Noto Sans", "Noto Sans Devanagari", "Nirmala UI", sans-serif; color: #14212B; background: #F6F3EC; margin: 0; padding: 24px; }
    .sheet { max-width: 920px; margin: 0 auto; background: #FFFFFF; border: 1px solid #D8D3C8; border-radius: 10px; overflow: hidden; }
    .banner { background: #0F5B56; color: #FFFFFF; padding: 16px 22px; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    .banner h1 { margin: 0; font-size: 20px; }
    .banner .meta { text-align: right; font-size: 12px; opacity: 0.92; }
    .content { padding: 20px 22px; }
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 18px; font-size: 14px; margin-bottom: 14px; background: #FAF8F4; padding: 12px; border: 1px solid #E5E0D5; border-radius: 6px; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
    th, td { border: 1px solid #D8D3C8; padding: 8px 10px; text-align: left; vertical-align: top; }
    th { background: #14212B; color: #FFFFFF; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .muted { font-size: 11px; color: #52606D; margin-top: 2px; }
    .badge { display: inline-block; color: #FFFFFF; padding: 2px 7px; border-radius: 4px; font-size: 11px; font-weight: 600; }
    .totals { margin-top: 14px; padding: 10px 14px; background: #EEF6F5; border-left: 4px solid #0F5B56; font-weight: 600; font-size: 14px; }
    .signs { display: grid; grid-template-columns: repeat(2, 1fr); gap: 24px; margin-top: 32px; font-size: 12px; }
    .sign-line { border-top: 1px solid #14212B; padding-top: 6px; }
    .disclaimer { margin-top: 20px; font-size: 12px; color: #475569; border-top: 1px dashed #CBD5E1; padding-top: 10px; }
    .print-bar { margin-bottom: 12px; text-align: right; }
    .print-btn { background: #0F5B56; color: #fff; border: 0; padding: 8px 14px; border-radius: 6px; cursor: pointer; font-weight: 600; }
    @media print { body { background: #FFFFFF; padding: 0; } .sheet { border: 0; border-radius: 0; } .print-bar { display: none; } }
  </style>
</head>
<body>
  <div class="print-bar">
    <button class="print-btn" onclick="window.print()">Print / Save as PDF (प्रिंट करें)</button>
  </div>
  <div class="sheet">
    <div class="banner">
      <div>
        <h1>DawaKavach | दवा कवच</h1>
        <div>Rule 65 Quarantine &amp; Return Memo · नियम 65 क्वारंटीन एवं वापसी मेमो</div>
      </div>
      <div class="meta">
        <div>Snapshot v${snapshotVersion}</div>
        <div>${ts}</div>
      </div>
    </div>
    <div class="content">
      <div class="grid">
        <div><strong>Pharmacy / दवा दुकान:</strong> ${shopName}</div>
        <div><strong>Distributor / सप्लायर:</strong> ${supplierName}</div>
        <div><strong>Invoice Ref / बिल नंबर:</strong> ${invoiceNo}</div>
        <div><strong>Invoice Date / बिल तिथि:</strong> ${invoiceDate}</div>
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
        <tbody>${rowsHtml.join("")}</tbody>
      </table>
      <div class="totals">
        Total Quarantined Units (कुल क्वारंटीन इकाइयाँ): ${totalQty} &nbsp;|&nbsp;
        Total Exposure / Credit Claim (कुल मूल्य): ₹ ${totalVal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </div>
      <div class="signs">
        <div class="sign-line"><strong>Registered Pharmacist / पंजीकृत फार्मासिस्ट</strong><br/>Signature, License No. &amp; Stamp</div>
        <div class="sign-line"><strong>Distributor Receiver / वितरक प्रतिनिधि</strong><br/>Signature, Date &amp; Credit Note Ref</div>
      </div>
      <div class="disclaimer">
        <div>${escapeHtml(STATUTORY_DISCLAIMER_EN)}</div>
        <div>${escapeHtml(STATUTORY_DISCLAIMER_HI)}</div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

export function buildEscalationHtml(payload = {}) {
  const alert = payload.alert || {};
  const exp = payload.explanation || {};
  const cat = String(alert.category || "NSQ").toUpperCase();
  const act = exp.act_info || ACT_MAPPING[cat] || ACT_MAPPING.NSQ;

  const batchNo = escapeHtml(payload.batch_no || alert.batch_no_raw || "UNKNOWN");
  const brandName = escapeHtml(payload.brand_name || alert.brand_name || "N/A");
  const molecule = escapeHtml(payload.molecule || alert.molecule || "N/A");
  const manufacturer = escapeHtml(payload.manufacturer || alert.manufacturer || "N/A");
  const mfgExp = escapeHtml(payload.mfg_exp || alert.mfg_exp || "N/A");
  const stateUt = escapeHtml(payload.state_ut || alert.state_ut || "State / UT Drug Control Authority");
  const labSource = escapeHtml(alert.lab_source || "CDSCO / State Drug Testing Laboratory");
  const failedTests = escapeHtml(alert.failed_tests || payload.failed_tests || "Quality / Labelling Non-Compliance");
  const reportedMonth = escapeHtml(alert.reported_month || "N/A");
  const cartonMismatch = escapeHtml(payload.carton_mismatch_note || "");
  const reporterRole = escapeHtml(payload.reporter_role || "Citizen / Retail Chemist");
  const snapshotVersion = escapeHtml(payload.snapshot_version || 1);
  const ts = escapeHtml(istUtcTimestamp());

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>DawaKavach | दवा कवच — Regulatory Escalation Draft</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;600;700&display=swap" rel="stylesheet" />
  <style>
    body { font-family: system-ui, "Noto Sans", "Noto Sans Devanagari", "Nirmala UI", sans-serif; color: #14212B; background: #F6F3EC; margin: 0; padding: 24px; }
    .sheet { max-width: 860px; margin: 0 auto; background: #FFFFFF; border: 1px solid #D8D3C8; border-radius: 10px; overflow: hidden; }
    .banner { background: #0F5B56; color: #FFFFFF; padding: 16px 22px; display: flex; justify-content: space-between; align-items: center; }
    .content { padding: 20px 22px; font-size: 14px; line-height: 1.55; }
    table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 13px; }
    th, td { border: 1px solid #D8D3C8; padding: 8px 10px; text-align: left; }
    th { background: #14212B; color: #FFFFFF; width: 220px; }
    .box { background: #FAF8F4; border-left: 4px solid #0F5B56; padding: 10px 14px; margin: 12px 0; }
    .print-bar { margin-bottom: 12px; text-align: right; }
    .print-btn { background: #0F5B56; color: #fff; border: 0; padding: 8px 14px; border-radius: 6px; cursor: pointer; font-weight: 600; }
    @media print { body { background: #FFFFFF; padding: 0; } .sheet { border: 0; } .print-bar { display: none; } }
  </style>
</head>
<body>
  <div class="print-bar"><button class="print-btn" onclick="window.print()">Print / Save as PDF (प्रिंट करें)</button></div>
  <div class="sheet">
    <div class="banner">
      <div><strong>DawaKavach | दवा कवच</strong><br/>Regulatory Escalation Draft · नियामक शिकायत प्रारूप</div>
      <div style="text-align:right;font-size:12px;">Snapshot v${snapshotVersion}<br/>${ts}</div>
    </div>
    <div class="content">
      <p><strong>To:</strong><br/>
      The State Drugs Controller (${stateUt}) / Central Drugs Standard Control Organisation (CDSCO)<br/>
      <strong>Submitted by:</strong> ${reporterRole} (Zero-PII Draft — fill your contact details before filing)</p>

      <p><strong>Subject:</strong> Intimation regarding Suspected <strong>${escapeHtml(cat)}</strong> Batch <strong>${batchNo}</strong> under <strong>${escapeHtml(act.section)} (${escapeHtml(act.section_hi)})</strong> of the Drugs &amp; Cosmetics Act, 1940.</p>

      <table>
        <tr><th>Batch Number / बैच</th><td><strong>${batchNo}</strong></td></tr>
        <tr><th>Brand / Molecule</th><td>${brandName} (${molecule})</td></tr>
        <tr><th>Manufacturer</th><td>${manufacturer}</td></tr>
        <tr><th>Mfg / Expiry</th><td>${mfgExp}</td></tr>
        <tr><th>Statutory Category</th><td>${escapeHtml(cat)} — ${escapeHtml(act.section)} (${escapeHtml(act.section_hi)})</td></tr>
        <tr><th>Testing Lab / Month</th><td>${labSource} (${reportedMonth})</td></tr>
        <tr><th>Failed Parameters</th><td>${failedTests}</td></tr>
      </table>

      <div class="box">
        <strong>Clinical &amp; Patient Impact (EN / HI):</strong><br/>
        ${escapeHtml(exp.summary_en || failedTests)}<br/>
        <span style="color:#475569">${escapeHtml(exp.summary_hi || "")}</span>
      </div>

      ${cartonMismatch ? `<div class="box" style="border-left-color:#DC2626"><strong>Carton QR vs Cut-Strip Mismatch:</strong> ${cartonMismatch}</div>` : ""}

      <p><strong>Action Requested:</strong> Remaining strips have been quarantined and original packaging + bill are preserved for Drug Inspector inspection.</p>
      <p style="font-size:12px;color:#52606D;border-top:1px dashed #CBD5E1;padding-top:10px;">
        ${escapeHtml(STATUTORY_DISCLAIMER_EN)}<br/>${escapeHtml(STATUTORY_DISCLAIMER_HI)}
      </p>
    </div>
  </div>
</body>
</html>`;
}

function wrapLines(text, maxChars = 84) {
  const words = asciiSafe(text).split(" ");
  const lines = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > maxChars) {
      if (cur) lines.push(cur);
      cur = w;
    } else {
      cur = (cur + " " + w).trim();
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [""];
}

export async function buildQuarantinePdfBytes(payload = {}, pdfLibModule = null) {
  const PDFLib = pdfLibModule || (typeof globalThis !== "undefined" ? globalThis.PDFLib : null);
  if (!PDFLib?.PDFDocument) {
    throw new Error("pdf-lib is not loaded.");
  }
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]); // A4
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const teal = rgb(15 / 255, 91 / 255, 86 / 255);
  const ink = rgb(20 / 255, 33 / 255, 43 / 255);
  const muted = rgb(82 / 255, 96 / 255, 109 / 255);

  page.drawRectangle({ x: 36, y: 760, width: 523, height: 52, color: teal });
  page.drawText("DawaKavach - Rule 65 Quarantine & Return Slip (EN)", {
    x: 48,
    y: 788,
    size: 14,
    font: bold,
    color: rgb(1, 1, 1),
  });
  page.drawText(`Snapshot v${asciiSafe(payload.snapshot_version || 1)}  |  ${asciiSafe(istUtcTimestamp())}`, {
    x: 48,
    y: 771,
    size: 9,
    font,
    color: rgb(0.9, 0.96, 0.95),
  });

  let y = 735;
  const metaLines = [
    `Pharmacy: ${asciiSafe(payload.shop_name || "Retail / Hospital Pharmacy")}`,
    `Supplier: ${asciiSafe(payload.supplier_name || "Wholesale Distributor")}`,
    `Invoice Ref: ${asciiSafe(payload.invoice_no || "N/A")}   Date: ${asciiSafe(payload.invoice_date || new Date().toISOString().slice(0, 10))}`,
  ];
  for (const ml of metaLines) {
    page.drawText(ml, { x: 36, y, size: 10, font: bold, color: ink });
    y -= 16;
  }

  y -= 8;
  page.drawText("Batch | Product | Act 1940 | Qty | MRP (INR) | Value (INR)", {
    x: 36,
    y,
    size: 9.5,
    font: bold,
    color: teal,
  });
  y -= 14;

  const rows = payload.rows || payload.items || [];
  let totalQty = 0;
  let totalVal = 0;

  for (const r of rows.slice(0, 26)) {
    const alert = r.matched_alert || {};
    const cat = asciiSafe(alert.category || r.category || "NSQ").toUpperCase();
    const act = ACT_MAPPING[cat] || ACT_MAPPING.NSQ;
    const qty = Number.parseInt(r.qty ?? 0, 10) || 0;
    const mrp = Number.parseFloat(r.mrp ?? 0) || 0;
    const val = r.line_value_inr != null ? Number(r.line_value_inr) : Number((qty * mrp).toFixed(2));
    totalQty += qty;
    totalVal += val;

    const line = `${asciiSafe(r.batch_no_raw || r.batch || "N/A")} | ${asciiSafe(r.product || alert.brand_name || "Unknown").slice(0, 26)} | ${cat} (${act.section}) | ${qty} | ${mrp.toFixed(2)} | ${val.toFixed(2)}`;
    page.drawText(line, { x: 36, y, size: 8.8, font, color: ink });
    y -= 14;
  }

  y -= 12;
  page.drawText(
    `Total Quarantined Units: ${totalQty}   |   Total INR Exposure: INR ${totalVal.toFixed(2)}`,
    { x: 36, y, size: 10.5, font: bold, color: ink }
  );
  y -= 28;
  for (const dl of wrapLines(STATUTORY_DISCLAIMER_EN, 90)) {
    page.drawText(dl, { x: 36, y, size: 8, font, color: muted });
    y -= 11;
  }

  return doc.save();
}

export async function buildEscalationPdfBytes(payload = {}, pdfLibModule = null) {
  const PDFLib = pdfLibModule || (typeof globalThis !== "undefined" ? globalThis.PDFLib : null);
  if (!PDFLib?.PDFDocument) {
    throw new Error("pdf-lib is not loaded.");
  }
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const teal = rgb(15 / 255, 91 / 255, 86 / 255);
  const ink = rgb(20 / 255, 33 / 255, 43 / 255);
  const muted = rgb(82 / 255, 96 / 255, 109 / 255);

  const alert = payload.alert || {};
  const exp = payload.explanation || {};
  const cat = asciiSafe(alert.category || "NSQ").toUpperCase();
  const act = exp.act_info || ACT_MAPPING[cat] || ACT_MAPPING.NSQ;

  page.drawRectangle({ x: 36, y: 760, width: 523, height: 52, color: teal });
  page.drawText("DawaKavach - Regulatory Escalation Draft (EN)", {
    x: 48,
    y: 788,
    size: 14,
    font: bold,
    color: rgb(1, 1, 1),
  });
  page.drawText(`Drugs & Cosmetics Act, 1940 (${act.section})  |  ${asciiSafe(istUtcTimestamp())}`, {
    x: 48,
    y: 771,
    size: 9,
    font,
    color: rgb(0.9, 0.96, 0.95),
  });

  let y = 730;
  const blocks = [
    `To: State Drugs Controller (${asciiSafe(payload.state_ut || alert.state_ut || "State Authority")}) / CDSCO`,
    `Submitted By: ${asciiSafe(payload.reporter_role || "Citizen / Retail Chemist")} (Zero-PII Draft)`,
    `Batch No: ${asciiSafe(payload.batch_no || alert.batch_no_raw || "UNKNOWN")}`,
    `Brand / Molecule: ${asciiSafe(payload.brand_name || alert.brand_name || "N/A")} (${asciiSafe(payload.molecule || alert.molecule || "N/A")})`,
    `Manufacturer: ${asciiSafe(payload.manufacturer || alert.manufacturer || "N/A")}`,
    `Category: ${cat} (${act.section})`,
    `Lab / Month: ${asciiSafe(alert.lab_source || "CDSCO / State Lab")} (${asciiSafe(alert.reported_month || "N/A")})`,
    `Failed Tests: ${asciiSafe(alert.failed_tests || payload.failed_tests || "Quality / Labelling Non-Compliance")}`,
    `Summary: ${asciiSafe(exp.summary_en || "")}`,
  ];
  if (payload.carton_mismatch_note) {
    blocks.push(`Carton vs Strip Mismatch: ${asciiSafe(payload.carton_mismatch_note)}`);
  }

  for (const blk of blocks) {
    for (const line of wrapLines(blk, 88)) {
      page.drawText(line, { x: 36, y, size: 10, font, color: ink });
      y -= 15;
    }
    y -= 4;
  }

  y -= 16;
  for (const dl of wrapLines(STATUTORY_DISCLAIMER_EN, 90)) {
    page.drawText(dl, { x: 36, y, size: 8, font, color: muted });
    y -= 11;
  }

  return doc.save();
}
