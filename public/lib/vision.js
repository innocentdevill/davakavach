/**
 * Browser-only <canvas> glare-suppression pipeline, multi-pass jsQR decoding,
 * and lazy-loaded tesseract.js OCR (zero server image upload, <= 1400px max edge).
 */

import { normalizeBatch } from "./matcher.js";

const MAX_EDGE = 1400;
const BATCH_LINE_RE =
  /(?:BATCH\s*(?:NO\.?|NUM(?:BER)?)?|B\.?\s*NO\.?|BNO|LOT\s*(?:NO\.?)?)[:.\-\s#]*([A-Z0-9][A-Z0-9\-/]{2,16})/gi;
const DATE_RE =
  /(?:EXP(?:IRY)?|MFG|MFD|DOM|USE\s*BY)[:.\-\s]*([0-9]{2}[/\-.][0-9]{2,4}|[A-Z]{3}[/\-\s]?[0-9]{2,4})/gi;
const ALNUM_CAND_RE = /\b[A-Z0-9][A-Z0-9\-]{3,14}\b/g;

const STOPWORDS = new Set([
  "BATCH", "EXPIRY", "INDIA", "TABLETS", "CAPSULES", "STRIP", "BLISTER",
  "PHARMA", "DRUGS", "STORE", "BELOW", "KEEP", "REACH", "CHILDREN",
  "SCHEDULE", "CAUTION", "PRICE", "INCL", "TAXES", "RETAIL", "WARNING",
]);

function loadExternalScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if (existing.dataset.loaded === "true") return resolve();
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)));
      return;
    }
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => {
      s.dataset.loaded = "true";
      resolve();
    };
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

export async function ensureJsQR() {
  if (window.jsQR) return window.jsQR;
  await loadExternalScript("https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js");
  return window.jsQR;
}

export async function ensureTesseract() {
  if (window.Tesseract) return window.Tesseract;
  await loadExternalScript("https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js");
  return window.Tesseract;
}

function fileToImageBitmapOrElement(fileOrBlob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(fileOrBlob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode image file."));
    };
    img.src = url;
  });
}

function boxBlurGray(gray, w, h, radius) {
  // Fast separable 1D horizontal + vertical box blur via prefix sums
  const horiz = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    const prefix = new Float32Array(w + 1);
    for (let x = 0; x < w; x++) prefix[x + 1] = prefix[x] + gray[rowOff + x];
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      horiz[rowOff + x] = (prefix[x1 + 1] - prefix[x0]) / (x1 - x0 + 1);
    }
  }
  const out = new Float32Array(w * h);
  const prefix = new Float32Array(h + 1);
  for (let x = 0; x < w; x++) {
    prefix[0] = 0;
    for (let y = 0; y < h; y++) prefix[y + 1] = prefix[y] + horiz[y * w + x];
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(h - 1, y + radius);
      out[y * w + x] = (prefix[y1 + 1] - prefix[y0]) / (y1 - y0 + 1);
    }
  }
  return out;
}

export async function preprocessFoilCanvas(fileOrBlob) {
  const img = await fileToImageBitmapOrElement(fileOrBlob);
  const origW = img.naturalWidth || img.width;
  const origH = img.naturalHeight || img.height;
  const maxDim = Math.max(origW, origH, 1);
  const scale = maxDim > MAX_EDGE ? MAX_EDGE / maxDim : 1;
  const w = Math.max(1, Math.round(origW * scale));
  const h = Math.max(1, Math.round(origH * scale));

  const origCanvas = document.createElement("canvas");
  origCanvas.width = w;
  origCanvas.height = h;
  const origCtx = origCanvas.getContext("2d", { willReadFrequently: true });
  origCtx.drawImage(img, 0, 0, w, h);

  const imgData = origCtx.getImageData(0, 0, w, h);
  const px = imgData.data;
  const gray = new Float32Array(w * h);
  for (let i = 0, p = 0; i < px.length; i += 4, p++) {
    gray[p] = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
  }

  // Flat-field division cancels foil specular glare
  const radius = Math.max(12, Math.round(Math.min(w, h) * 0.045));
  const bg = boxBlurGray(gray, w, h, radius);
  const flat = new Uint8ClampedArray(w * h);
  let minV = 255;
  let maxV = 0;
  for (let p = 0; p < gray.length; p++) {
    const val = Math.min(255, Math.max(0, (gray[p] / Math.max(1, bg[p])) * 200));
    flat[p] = val;
    if (val < minV) minV = val;
    if (val > maxV) maxV = val;
  }

  // Adaptive contrast stretch + 3x3 unsharp sharpen
  const span = Math.max(16, maxV - minV);
  const stretched = new Uint8ClampedArray(w * h);
  for (let p = 0; p < flat.length; p++) {
    stretched[p] = Math.min(255, Math.max(0, ((flat[p] - minV) * 255) / span));
  }

  const sharp = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
        sharp[idx] = stretched[idx];
      } else {
        const val =
          5 * stretched[idx] -
          stretched[idx - 1] -
          stretched[idx + 1] -
          stretched[idx - w] -
          stretched[idx + w];
        sharp[idx] = Math.min(255, Math.max(0, val));
      }
    }
  }

  const procCanvas = document.createElement("canvas");
  procCanvas.width = w;
  procCanvas.height = h;
  const procCtx = procCanvas.getContext("2d");
  const procImg = procCtx.createImageData(w, h);
  for (let p = 0, i = 0; p < sharp.length; p++, i += 4) {
    const v = sharp[p];
    procImg.data[i] = v;
    procImg.data[i + 1] = v;
    procImg.data[i + 2] = v;
    procImg.data[i + 3] = 255;
  }
  procCtx.putImageData(procImg, 0, 0);

  // Side-by-side preview canvas
  const previewW = Math.min(500, w);
  const previewH = Math.max(1, Math.round((h * previewW) / w));
  const divider = 4;
  const sideCanvas = document.createElement("canvas");
  sideCanvas.width = previewW * 2 + divider;
  sideCanvas.height = previewH;
  const sCtx = sideCanvas.getContext("2d");
  sCtx.drawImage(origCanvas, 0, 0, previewW, previewH);
  sCtx.fillStyle = "#0F5B56";
  sCtx.fillRect(previewW, 0, divider, previewH);
  sCtx.drawImage(procCanvas, previewW + divider, 0, previewW, previewH);

  return {
    origCanvas,
    procCanvas,
    previewDataUrl: sideCanvas.toDataURL("image/png"),
    width: w,
    height: h,
  };
}

export function extractBatchCandidates(text) {
  const candidates = [];
  const seen = new Set();
  const add = (tok) => {
    const norm = normalizeBatch(tok);
    if (norm.length < 4 || norm.length > 16) return;
    if (STOPWORDS.has(norm)) return;
    if (!/\d/.test(norm)) return;
    if (!seen.has(norm)) {
      seen.add(norm);
      candidates.push(String(tok).trim().replace(/^[.,:;]+|[.,:;]+$/g, ""));
    }
  };

  const upper = String(text || "").toUpperCase();
  for (const m of upper.matchAll(BATCH_LINE_RE)) add(m[1]);
  for (const m of upper.matchAll(ALNUM_CAND_RE)) add(m[0]);

  const dates = [];
  for (const m of upper.matchAll(DATE_RE)) dates.push(m[0].trim());

  return { candidates: candidates.slice(0, 8), dates: dates.slice(0, 4) };
}

export async function runFoilOcrInBrowser(fileOrBlob, onProgress = null) {
  const prep = await preprocessFoilCanvas(fileOrBlob);
  let text = "";
  let ocrAvailable = true;
  let note = "";

  try {
    const Tesseract = await ensureTesseract();
    const result = await Tesseract.recognize(prep.procCanvas, "eng", {
      logger: (m) => {
        if (onProgress && m.status) onProgress(`${m.status} ${Math.round((m.progress || 0) * 100)}%`);
      },
    });
    text = result?.data?.text || "";
    const extracted = extractBatchCandidates(text);
    note = extracted.candidates.length
      ? `Browser WASM OCR extracted ${extracted.candidates.length} candidate(s) after flat-field glare suppression.`
      : "Glare-suppressed preview ready. OCR could not isolate a clear batch token — inspect the enhanced image and enter manually if needed.";
    return {
      ocr_available: true,
      extracted_text: text.trim(),
      candidates: extracted.candidates,
      dates_detected: extracted.dates,
      preview_image: prep.previewDataUrl,
      confidence_note: note,
    };
  } catch (err) {
    ocrAvailable = false;
    note = `Glare-suppressed preview generated locally. Tesseract.js WASM could not load (${err.message}); enter the batch printed in the enhanced preview manually.`;
    return {
      ocr_available: ocrAvailable,
      extracted_text: "",
      candidates: [],
      dates_detected: [],
      preview_image: prep.previewDataUrl,
      confidence_note: note,
    };
  }
}

export async function decodeQrInBrowser(fileOrBlob) {
  const prep = await preprocessFoilCanvas(fileOrBlob);
  const jsQR = await ensureJsQR();

  const tryCanvas = (canvas, label) => {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const hit = jsQR(data.data, data.width, data.height, { inversionAttempts: "attemptBoth" });
    return hit?.data ? { decoded: true, payload: hit.data.trim(), pass_used: label } : null;
  };

  // Pass 1: original downscaled
  let hit = tryCanvas(prep.origCanvas, "original");
  if (hit) return hit;

  // Pass 2: glare-suppressed high-contrast
  hit = tryCanvas(prep.procCanvas, "glare_suppressed");
  if (hit) return hit;

  // Pass 3: 2x upscaled canvas
  const upCanvas = document.createElement("canvas");
  upCanvas.width = prep.origCanvas.width * 2;
  upCanvas.height = prep.origCanvas.height * 2;
  const uCtx = upCanvas.getContext("2d");
  uCtx.imageSmoothingEnabled = false;
  uCtx.drawImage(prep.origCanvas, 0, 0, upCanvas.width, upCanvas.height);
  hit = tryCanvas(upCanvas, "upscaled_2x");
  if (hit) return hit;

  return {
    decoded: false,
    payload: "",
    pass_used: null,
    fallback_message:
      "Could not detect a QR code across 3 browser passes. Move closer in even light or paste the GS1/QR string directly.",
  };
}
