/**
 * Pure-Node (zero external dependencies) generator for demo assets & PWA icons.
 * Generates:
 *   - public/demo_assets/sample_blister_foil.png
 *   - public/demo_assets/sample_invoice.csv
 *   - public/demo_assets/sample_carton_qr_payload.txt
 *   - public/icons/icon-192.png
 *   - public/icons/icon-512.png
 *   - public/icons/favicon.svg
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// -------------------- Minimal Pure-JS PNG Encoder --------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// -------------------- Minimal 5x7 Bitmap Font --------------------

const FONT_5X7 = {
  " ": [0, 0, 0, 0, 0, 0, 0],
  ":": [0, 4, 4, 0, 4, 4, 0],
  "-": [0, 0, 0, 31, 0, 0, 0],
  "/": [1, 2, 2, 4, 8, 8, 16],
  ".": [0, 0, 0, 0, 0, 12, 12],
  "+": [0, 4, 4, 31, 4, 4, 0],
  "|": [4, 4, 4, 4, 4, 4, 4],
  "0": [14, 17, 19, 21, 25, 17, 14],
  "1": [4, 12, 4, 4, 4, 4, 14],
  "2": [14, 17, 1, 6, 8, 16, 31],
  "3": [30, 1, 1, 14, 1, 1, 30],
  "4": [2, 6, 10, 18, 31, 2, 2],
  "5": [31, 16, 30, 1, 1, 17, 14],
  "6": [6, 8, 16, 30, 17, 17, 14],
  "7": [31, 1, 2, 4, 8, 8, 8],
  "8": [14, 17, 17, 14, 17, 17, 14],
  "9": [14, 17, 17, 15, 1, 2, 12],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  X: [17, 17, 10, 4, 10, 17, 17],
};

function setPx(buf, w, h, x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  const idx = (y * w + x) * 4;
  buf[idx] = r;
  buf[idx + 1] = g;
  buf[idx + 2] = b;
  buf[idx + 3] = a;
}

function fillRect(buf, w, h, x0, y0, rw, rh, r, g, b, a = 255) {
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(h, Math.round(y0 + rh)); y++) {
    for (let x = Math.max(0, Math.round(x0)); x < Math.min(w, Math.round(x0 + rw)); x++) {
      setPx(buf, w, h, x, y, r, g, b, a);
    }
  }
}

function drawText(buf, w, h, text, x0, y0, scale, color) {
  const [r, g, b] = color;
  let cx = x0;
  for (const ch of text.toUpperCase()) {
    const glyph = FONT_5X7[ch] || FONT_5X7[" "];
    for (let row = 0; row < 7; row++) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col++) {
        if ((bits >> (4 - col)) & 1) {
          fillRect(buf, w, h, cx + col * scale, y0 + row * scale, scale, scale, r, g, b, 255);
        }
      }
    }
    cx += 6 * scale;
  }
}

function generateBlisterFoilPng(outPath) {
  const w = 920;
  const h = 420;
  const rgba = Buffer.alloc(w * h * 4);

  // Metallic brushed foil gradient + diagonal glare reflection
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const base = 172 + Math.round(30 * (x / w - 0.5));
      const glare = Math.max(0, 78 - Math.floor(Math.abs(x * 0.55 + y * 0.85 - 470) / 2));
      const noise = ((x * 13 + y * 7) % 5) - 2;
      const v = Math.min(252, Math.max(115, base + glare + noise));
      setPx(rgba, w, h, x, y, v, Math.min(255, v + 2), Math.min(255, v + 4), 255);
    }
  }

  // Blister pocket outlines
  for (const cx of [145, 420, 695]) {
    fillRect(rgba, w, h, cx - 82, 36, 164, 128, 212, 217, 222);
    fillRect(rgba, w, h, cx - 82, 36, 164, 3, 128, 136, 144);
    fillRect(rgba, w, h, cx - 82, 161, 164, 3, 128, 136, 144);
    fillRect(rgba, w, h, cx - 82, 36, 3, 128, 128, 136, 144);
    fillRect(rgba, w, h, cx + 79, 36, 3, 128, 128, 136, 144);
  }

  drawText(rgba, w, h, "PANDOM-SR 40 | PANTOPRAZOLE+DOMPERIDONE", 46, 195, 3, [64, 74, 84]);
  // Embossed highlight + dark stamp simulating low-contrast foil print under specular glare
  drawText(rgba, w, h, "B.NO: DEM0-P4O1", 48, 246, 5, [242, 245, 248]);
  drawText(rgba, w, h, "B.NO: DEM0-P4O1", 46, 244, 5, [52, 58, 66]);
  drawText(rgba, w, h, "MFG 03/2025  EXP 02/2027", 46, 304, 3, [68, 76, 84]);
  drawText(rgba, w, h, "ALT STRIP: BT-26K409", 46, 344, 3, [76, 84, 92]);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, encodePngRgba(w, h, rgba));
}

function generateShieldPng(outPath, size) {
  const rgba = Buffer.alloc(size * size * 4);
  // Paper background #F6F3EC
  fillRect(rgba, size, size, 0, 0, size, size, 246, 243, 236, 255);

  const pad = Math.round(size * 0.08);
  // Teal tile #0F5B56
  fillRect(rgba, size, size, pad, pad, size - 2 * pad, size - 2 * pad, 15, 91, 86, 255);

  // Shield polygon scanline fill (#F6F3EC with #14212B border)
  const cx = size / 2;
  for (let y = Math.round(size * 0.18); y <= Math.round(size * 0.82); y++) {
    const t = (y - size * 0.18) / (size * 0.64);
    let halfW;
    if (t < 0.15) {
      halfW = size * 0.25;
    } else if (t < 0.58) {
      halfW = size * 0.25;
    } else {
      const k = (t - 0.58) / 0.42;
      halfW = size * 0.25 * (1 - k);
    }
    const xL = Math.round(cx - halfW);
    const xR = Math.round(cx + halfW);
    for (let x = xL; x <= xR; x++) {
      const isBorder = x <= xL + 3 || x >= xR - 3 || y <= Math.round(size * 0.18) + 3;
      if (isBorder) setPx(rgba, size, size, x, y, 20, 33, 43, 255);
      else setPx(rgba, size, size, x, y, 246, 243, 236, 255);
    }
  }

  // Clinical Teal cross inside shield
  const barW = Math.round(size * 0.09);
  const barL = Math.round(size * 0.26);
  const cy = Math.round(size * 0.47);
  fillRect(rgba, size, size, cx - barW / 2, cy - barL / 2, barW, barL, 15, 91, 86, 255);
  fillRect(rgba, size, size, cx - barL / 2, cy - barW / 2, barL, barW, 15, 91, 86, 255);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, encodePngRgba(size, size, rgba));
}

function generateInvoiceCsv(outPath) {
  const lines = [
    "batch,product,manufacturer,exp,qty,mrp",
    "56002222,Aspirin-325 Tablets IP,Regional Formulations Pvt. Ltd.,2026-12,24,18.50",
    "DEMO-P401,PanDom-SR 40 Capsules,Kavach Demo Labs Pvt. Ltd.,2027-02,15,148.00",
    "BT-26K409,ZithroKure-500 Tablets,Sharda Biopharma Pvt. Ltd.,2027-06,12,119.00",
    "SAFE-1042A,Metformin 500 mg SR,Apex Generics India,2027-11,40,42.00",
    "SAFE-2088M,Amlodipine 5 mg Tablets,Suncrest Remedies,2028-01,30,56.00",
    "SAFE-3319C,Vitamin D3 60000 IU,NutriCare Pharma,2027-09,20,132.00",
  ];
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join("\n") + "\n", "utf8");
}

function generateCartonQrTxt(outPath) {
  const content = [
    "# DawaKavach Sample Top-Level Carton QR Payloads (G.S.R. 823(E) & G.S.R. 554(E))",
    "",
    "## 1. COMPLETE_9_FIELD_MATCHING_PAYLOAD (Strip Batch: DEMO-P401, Expiry: 2027-02)",
    "(01)08901234567892(10)DEMO-P401(17)270200(11)250301(21)DKV-99881234|GENERIC:Pantoprazole 40 mg + Domperidone 30 mg SR|BRAND:PanDom-SR 40|MANUFACTURER:Kavach Demo Labs Pvt. Ltd., Haridwar, Uttarakhand|LICENSE_NO:UK/SC/P-2021/441",
    "",
    "## 2. MISMATCH_REPACKING_TEST_PAYLOAD (Strip Batch: 56002222, Expiry: 2026-12 -> Triggers RED Alert)",
    "(01)08909876543210(10)ALT-9910X(17)280500(11)250601(21)DKV-55110022|GENERIC:Aspirin Tablets IP 325 mg|BRAND:Aspirin-325|MANUFACTURER:Regional Formulations Pvt. Ltd., Baddi, HP|LICENSE_NO:HP/MNB/18/219",
    "",
  ].join("\n");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, content, "utf8");
}

function generateFaviconSvg(outPath) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect x="4" y="4" width="56" height="56" rx="14" fill="#0F5B56"/>
  <path d="M32 12 L49 18 V35 C49 45 41 51 32 54 C23 51 15 45 15 35 V18 Z" fill="#F6F3EC" stroke="#14212B" stroke-width="2"/>
  <rect x="29" y="23" width="6" height="18" rx="1.5" fill="#0F5B56"/>
  <rect x="23" y="29" width="18" height="6" rx="1.5" fill="#0F5B56"/>
</svg>
`;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, svg, "utf8");
}

const foilPath = path.join(ROOT, "public/demo_assets/sample_blister_foil.png");
const csvPath = path.join(ROOT, "public/demo_assets/sample_invoice.csv");
const qrPath = path.join(ROOT, "public/demo_assets/sample_carton_qr_payload.txt");
const icon192 = path.join(ROOT, "public/icons/icon-192.png");
const icon512 = path.join(ROOT, "public/icons/icon-512.png");
const favicon = path.join(ROOT, "public/icons/favicon.svg");

generateBlisterFoilPng(foilPath);
generateInvoiceCsv(csvPath);
generateCartonQrTxt(qrPath);
generateShieldPng(icon192, 192);
generateShieldPng(icon512, 512);
generateFaviconSvg(favicon);

console.log(
  JSON.stringify(
    {
      sample_blister_foil: foilPath,
      sample_invoice_csv: csvPath,
      sample_carton_qr_payload: qrPath,
      icons: [icon192, icon512, favicon],
    },
    null,
    2
  )
);
