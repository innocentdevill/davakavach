"""Glare-resilient OpenCV blister-foil OCR preprocessor and multi-pass QR decoder."""

from __future__ import annotations

import base64
import os
import re
import shutil
from typing import Any

import cv2
import numpy as np
import pytesseract

from backend.config import MAX_IMAGE_BYTES, MAX_IMAGE_EDGE
from backend.matcher import normalize_batch

_BATCH_LINE_RE = re.compile(
    r"(?:BATCH\s*(?:NO\.?|NUM(?:BER)?)?|B\.?\s*NO\.?|BNO|LOT\s*(?:NO\.?)?)[:.\-\s#]*([A-Z0-9][A-Z0-9\-/]{2,16})",
    re.IGNORECASE,
)
_DATE_RE = re.compile(
    r"(?:EXP(?:IRY)?|MFG|MFD|DOM|USE\s*BY)[:.\-\s]*([0-9]{2}[/\-.][0-9]{2,4}|[A-Z]{3}[/\-\s]?[0-9]{2,4})",
    re.IGNORECASE,
)
_ALNUM_CANDIDATE_RE = re.compile(r"\b[A-Z0-9][A-Z0-9\-]{3,14}\b")

_STOPWORDS = {
    "BATCH", "EXPIRY", "INDIA", "TABLETS", "CAPSULES", "STRIP", "BLISTER",
    "PHARMA", "INDIA", "DRUGS", "STORE", "BELOW", "KEEP", "REACH", "CHILDREN",
    "SCHEDULE", "CAUTION", "PRICE", "INCL", "TAXES", "RETAIL", "WARNING",
}


def find_tesseract_binary() -> str | None:
    """Locate tesseract OCR executable if installed on host."""
    found = shutil.which("tesseract")
    if found:
        return found
    if os.name == "nt":
        for candidate in (
            r"C:\Program Files\Tesseract-OCR\tesseract.exe",
            r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
        ):
            if os.path.exists(candidate):
                return candidate
    return None


def decode_image_bytes(raw_bytes: bytes) -> np.ndarray:
    """Validate byte size, decode BGR image, and downscale max edge to 1600px."""
    if not raw_bytes:
        raise ValueError("Empty image upload.")
    if len(raw_bytes) > MAX_IMAGE_BYTES:
        raise OverflowError(f"Image exceeds {MAX_IMAGE_BYTES // (1024 * 1024)} MB limit.")
    arr = np.frombuffer(raw_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None or img.size == 0:
        raise ValueError("Uploaded file is not a valid readable image.")

    h, w = img.shape[:2]
    max_dim = max(h, w)
    if max_dim > MAX_IMAGE_EDGE:
        scale = MAX_IMAGE_EDGE / float(max_dim)
        img = cv2.resize(
            img,
            (max(1, int(w * scale)), max(1, int(h * scale))),
            interpolation=cv2.INTER_AREA,
        )
    return img


def preprocess_foil_glare(img: np.ndarray) -> tuple[np.ndarray, np.ndarray, str]:
    """Run flat-field illumination division + CLAHE + sharpen; return processed gray, preview PNG base64."""
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape[:2]
    sigma = max(15.0, min(h, w) * 0.045)

    # Background illumination estimate + flat-field division cancels metallic specular glare
    background = cv2.GaussianBlur(gray, (0, 0), sigmaX=sigma, sigmaY=sigma)
    background = np.maximum(background, 1)
    flat_field = cv2.divide(gray, background, scale=255)

    # CLAHE sharpens faint embossed / dot-matrix foil text
    clahe = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8))
    enhanced = clahe.apply(flat_field)

    # Light CPU-friendly denoise + unsharp boost
    denoised = cv2.bilateralFilter(enhanced, d=5, sigmaColor=35, sigmaSpace=35)
    blurred = cv2.GaussianBlur(denoised, (0, 0), 1.0)
    sharpened = cv2.addWeighted(denoised, 1.35, blurred, -0.35, 0)

    # Build side-by-side preview (scaled down for lightweight UI payload)
    preview_max_w = 540
    scale = min(1.0, preview_max_w / float(max(w, 1)))
    pw = max(1, int(w * scale))
    ph = max(1, int(h * scale))
    orig_small = cv2.resize(img, (pw, ph), interpolation=cv2.INTER_AREA)
    proc_bgr = cv2.cvtColor(cv2.resize(sharpened, (pw, ph), interpolation=cv2.INTER_AREA), cv2.COLOR_GRAY2BGR)

    # Divider strip
    divider = np.full((ph, 4, 3), (15, 91, 86), dtype=np.uint8)
    combined = np.hstack([orig_small, divider, proc_bgr])
    ok, png_buf = cv2.imencode(".png", combined)
    if not ok:
        raise RuntimeError("Failed to encode preprocessed foil preview.")
    b64 = base64.b64encode(png_buf.tobytes()).decode("ascii")
    return sharpened, enhanced, f"data:image/png;base64,{b64}"


def _extract_candidates_from_text(text: str) -> tuple[list[str], list[str]]:
    """Extract candidate batch numbers and dates from OCR text."""
    candidates: list[str] = []
    seen_norm: set[str] = set()

    def _add_candidate(raw_tok: str) -> None:
        norm = normalize_batch(raw_tok)
        if len(norm) < 4 or len(norm) > 16:
            return
        if norm in _STOPWORDS:
            return
        # Batch tokens in pharma almost always contain at least one digit
        if not any(ch.isdigit() for ch in norm):
            return
        if norm not in seen_norm:
            seen_norm.add(norm)
            candidates.append(raw_tok.strip(" .,:;"))

    for match in _BATCH_LINE_RE.finditer(text):
        _add_candidate(match.group(1))

    for tok in _ALNUM_CANDIDATE_RE.findall(text.upper()):
        _add_candidate(tok)

    dates = [m.group(0).strip() for m in _DATE_RE.finditer(text)]
    return candidates[:8], dates[:4]


def _run_tesseract_variants(img_gray: np.ndarray, tesseract_cmd: str) -> tuple[str, list[str]]:
    pytesseract.pytesseract.tesseract_cmd = tesseract_cmd
    texts: list[str] = []
    configs = [
        "--oem 3 --psm 6 -c tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.-/: ",
        "--oem 3 --psm 11",
    ]
    for cfg in configs:
        try:
            txt = pytesseract.image_to_string(img_gray, config=cfg)
            if txt and txt.strip():
                texts.append(txt.strip())
        except Exception:
            continue

    combined = "\n".join(texts)
    cands, _ = _extract_candidates_from_text(combined)
    if cands:
        return combined, texts

    # Rotation fallback if embossed foil was photographed sideways/upside-down
    for rot_code in (cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_180, cv2.ROTATE_90_COUNTERCLOCKWISE):
        rotated = cv2.rotate(img_gray, rot_code)
        try:
            txt = pytesseract.image_to_string(rotated, config="--oem 3 --psm 6")
        except Exception:
            continue
        if txt and txt.strip():
            texts.append(txt.strip())
            cands_rot, _ = _extract_candidates_from_text(txt)
            if cands_rot:
                return "\n".join(texts), texts

    return combined, texts


def scan_blister_foil(raw_bytes: bytes) -> dict[str, Any]:
    """Run glare-resilient blister-foil pipeline + OCR (graceful fallback if Tesseract is absent)."""
    img = decode_image_bytes(raw_bytes)
    sharpened, enhanced, preview_data_url = preprocess_foil_glare(img)
    tesseract_cmd = find_tesseract_binary()

    if not tesseract_cmd:
        return {
            "tesseract_available": False,
            "extracted_text": "",
            "candidates": [],
            "dates_detected": [],
            "preview_image": preview_data_url,
            "confidence_note": (
                "Glare-suppressed preview generated with OpenCV flat-field + CLAHE. "
                "Tesseract OCR binary was not found on this host; please type the batch number from the enhanced image."
            ),
            "install_hint": (
                "Install tesseract-ocr (Ubuntu/Debian: apt-get install tesseract-ocr; "
                "Windows: UB-Mannheim Tesseract installer) for automatic text extraction."
            ),
        }

    # Try sharpened first, then CLAHE + adaptive threshold if needed
    extracted_text, _ = _run_tesseract_variants(sharpened, tesseract_cmd)
    candidates, dates = _extract_candidates_from_text(extracted_text)

    if not candidates:
        adap = cv2.adaptiveThreshold(
            enhanced, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 9
        )
        txt2, _ = _run_tesseract_variants(adap, tesseract_cmd)
        if txt2:
            extracted_text = (extracted_text + "\n" + txt2).strip()
            candidates, dates = _extract_candidates_from_text(extracted_text)

    note = (
        f"Extracted {len(candidates)} batch candidate(s) using OpenCV flat-field + CLAHE + Tesseract OCR."
        if candidates
        else "OCR completed on glare-suppressed image, but no clear batch token matched. Inspect the enhanced preview and enter manually if needed."
    )
    return {
        "tesseract_available": True,
        "extracted_text": extracted_text,
        "candidates": candidates,
        "dates_detected": dates,
        "preview_image": preview_data_url,
        "confidence_note": note,
        "install_hint": None,
    }


def extract_text_from_document_image(raw_bytes: bytes) -> dict[str, Any]:
    """Run OCR on an invoice/document photo using OpenCV preprocessing + Tesseract."""
    img = decode_image_bytes(raw_bytes)
    sharpened, enhanced, preview_data_url = preprocess_foil_glare(img)
    tesseract_cmd = find_tesseract_binary()
    if not tesseract_cmd:
        return {
            "tesseract_available": False,
            "text": "",
            "preview_image": preview_data_url,
            "message": "Tesseract OCR binary is not installed on this host. Please upload CSV or paste invoice rows instead.",
        }
    pytesseract.pytesseract.tesseract_cmd = tesseract_cmd
    text = ""
    try:
        text = pytesseract.image_to_string(sharpened, config="--oem 3 --psm 6")
        if len(text.strip()) < 15:
            text = pytesseract.image_to_string(enhanced, config="--oem 3 --psm 4")
    except Exception as exc:
        return {
            "tesseract_available": True,
            "text": "",
            "preview_image": preview_data_url,
            "message": f"OCR execution warning: {exc}",
        }
    return {
        "tesseract_available": True,
        "text": text.strip(),
        "preview_image": preview_data_url,
        "message": "Invoice OCR completed." if text.strip() else "No readable text detected in invoice image.",
    }


def decode_qr_from_image(raw_bytes: bytes) -> dict[str, Any]:
    """Multi-pass OpenCV QRCodeDetector without OS zbar dependencies."""
    img = decode_image_bytes(raw_bytes)
    detector = cv2.QRCodeDetector()

    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8)).apply(gray)
    upscaled = cv2.resize(img, None, fx=2.0, fy=2.0, interpolation=cv2.INTER_CUBIC)
    blur = cv2.GaussianBlur(clahe, (0, 0), 1.0)
    sharpened = cv2.addWeighted(clahe, 1.4, blur, -0.4, 0)
    _, otsu = cv2.threshold(clahe, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

    passes: list[tuple[str, np.ndarray]] = [
        ("original", img),
        ("grayscale", gray),
        ("clahe", clahe),
        ("upscaled_2x", upscaled),
        ("sharpened", sharpened),
        ("otsu_binary", otsu),
    ]

    for pass_name, candidate_img in passes:
        try:
            ok, decoded_info, _, _ = detector.detectAndDecodeMulti(candidate_img)
            if ok and decoded_info:
                non_empty = [d.strip() for d in decoded_info if d and d.strip()]
                if non_empty:
                    return {
                        "decoded": True,
                        "payload": non_empty[0],
                        "payloads": non_empty,
                        "pass_used": pass_name,
                        "fallback_message": None,
                    }
        except Exception:
            pass
        try:
            single, _, _ = detector.detectAndDecode(candidate_img)
            if single and single.strip():
                val = single.strip()
                return {
                    "decoded": True,
                    "payload": val,
                    "payloads": [val],
                    "pass_used": pass_name,
                    "fallback_message": None,
                }
        except Exception:
            pass

    return {
        "decoded": False,
        "payload": "",
        "payloads": [],
        "pass_used": None,
        "fallback_message": (
            "Could not detect a crisp QR code after 6 contrast/scale passes. "
            "Please take a closer, well-lit photo or paste the raw QR/GS1 text directly."
        ),
    }
