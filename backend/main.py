"""FastAPI application entrypoint and static PWA server for DawaKavach."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.carton_audit import audit_carton_vs_strip, parse_carton_qr
from backend.config import (
    ACT_MAPPING,
    CORS_ORIGINS,
    DEMO_ASSETS_DIR,
    FRONTEND_DIR,
    MAX_CSV_BYTES,
    MAX_IMAGE_BYTES,
    STATUTORY_DISCLAIMER_EN,
    STATUTORY_DISCLAIMER_HI,
)
from backend.db import (
    ensure_db_ready,
    fetch_all_alerts,
    get_connection,
    get_stats_summary,
    query_alerts,
    save_push_subscription,
    upsert_watch_items,
    utc_now_iso,
)
from backend.invoice_audit import audit_invoice_rows, parse_csv_rows, parse_text_rows
from backend.matcher import match_batch
from backend.pdf_gen import (
    build_escalation_draft_pdf,
    build_quarantine_html,
    build_quarantine_slip_pdf,
    init_devanagari_font,
)
from backend.push_service import ensure_vapid_keys
from backend.sync_worker import apply_late_state_simulation, reset_simulation
from backend.translator import explain_alert, get_glossary
from backend.vision import (
    decode_qr_from_image,
    extract_text_from_document_image,
    find_tesseract_binary,
    scan_blister_foil,
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_db_ready()
    ensure_vapid_keys()
    init_devanagari_font()
    yield


app = FastAPI(
    title="DawaKavach — दवा कवच",
    description="Zero-GPU, privacy-preserving Indian medicine batch-recall shield (CDSCO & State Drug Labs).",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


# -------------------- Request Schemas (snake_case) --------------------

class CartonParseRequest(BaseModel):
    raw_qr: str = Field(..., min_length=1, max_length=4000)
    include_demo: bool = True


class CartonAuditRequest(BaseModel):
    carton_qr: str = Field(..., min_length=1, max_length=4000)
    batch_no: str = Field(..., min_length=1, max_length=120)
    expiry: str | None = Field(default=None, max_length=64)
    include_demo: bool = True


class WatchBatchItem(BaseModel):
    batch_no: str = Field(..., min_length=1, max_length=120)
    label: str = Field(default="", max_length=120)


class WatchCheckRequest(BaseModel):
    watch_id: str = Field(..., min_length=4, max_length=128)
    batches: list[WatchBatchItem] = Field(default_factory=list)
    include_demo: bool = True


class PushKeys(BaseModel):
    p256dh: str = Field(..., min_length=8)
    auth: str = Field(..., min_length=4)


class PushSubscriptionPayload(BaseModel):
    endpoint: str = Field(..., min_length=8)
    keys: PushKeys


class PushSubscribeRequest(BaseModel):
    watch_id: str = Field(..., min_length=4, max_length=128)
    subscription: PushSubscriptionPayload
    batches: list[WatchBatchItem] = Field(default_factory=list)


class InvoiceTextRequest(BaseModel):
    raw_text: str = Field(..., min_length=1)
    include_demo: bool = True


class PdfSlipRequest(BaseModel):
    shop_name: str = "Retail / Hospital Pharmacy"
    supplier_name: str = "Wholesale Stockist"
    invoice_no: str = "INV-2026-001"
    invoice_date: str = ""
    snapshot_version: int = 1
    rows: list[dict[str, Any]] = Field(default_factory=list)


class EscalationPdfRequest(BaseModel):
    batch_no: str = ""
    brand_name: str = ""
    molecule: str = ""
    manufacturer: str = ""
    mfg_exp: str = ""
    state_ut: str = ""
    failed_tests: str = ""
    reporter_role: str = "Citizen / Retail Chemist"
    purchase_note: str = "Original medicine strip/carton and purchase bill preserved for inspection."
    carton_mismatch_note: str = ""
    snapshot_version: int = 1
    alert: dict[str, Any] = Field(default_factory=dict)
    explanation: dict[str, Any] = Field(default_factory=dict)


# -------------------- Helper for lookup enrichment --------------------

def _enrich_match_payload(match_res: dict[str, Any]) -> dict[str, Any]:
    for bucket in ("exact_matches", "near_matches"):
        for item in match_res.get(bucket, []):
            item["explanation"] = explain_alert(item["alert"])
    if match_res.get("best_match") and "explanation" not in match_res["best_match"]:
        match_res["best_match"]["explanation"] = explain_alert(match_res["best_match"]["alert"])
    return match_res


# -------------------- API Routes --------------------

@app.get("/api/health")
def api_health() -> dict[str, Any]:
    has_font, font_path = init_devanagari_font()
    tess_path = find_tesseract_binary()
    conn = get_connection()
    try:
        alert_count = conn.execute("SELECT COUNT(*) FROM nsq_alerts").fetchone()[0]
        latest = conn.execute("SELECT version, label FROM snapshots ORDER BY version DESC LIMIT 1").fetchone()
    finally:
        conn.close()
    return {
        "status": "ok",
        "service": "DawaKavach",
        "timestamp": utc_now_iso(),
        "alert_count": alert_count,
        "snapshot_version": latest["version"] if latest else 1,
        "snapshot_label": latest["label"] if latest else "Baseline",
        "tesseract_available": bool(tess_path),
        "tesseract_path": tess_path,
        "devanagari_pdf_font_available": has_font,
        "devanagari_pdf_font_path": font_path,
        "statutory_disclaimer_en": STATUTORY_DISCLAIMER_EN,
        "statutory_disclaimer_hi": STATUTORY_DISCLAIMER_HI,
    }


@app.get("/api/stats")
def api_stats() -> dict[str, Any]:
    conn = get_connection()
    try:
        stats = get_stats_summary(conn)
        stats["act_mapping"] = ACT_MAPPING
        stats["statutory_disclaimer_en"] = STATUTORY_DISCLAIMER_EN
        stats["statutory_disclaimer_hi"] = STATUTORY_DISCLAIMER_HI
        return stats
    finally:
        conn.close()


@app.get("/api/glossary")
def api_glossary() -> dict[str, Any]:
    data = get_glossary()
    data["statutory_disclaimer_en"] = STATUTORY_DISCLAIMER_EN
    data["statutory_disclaimer_hi"] = STATUTORY_DISCLAIMER_HI
    return data


@app.get("/api/lookup")
def api_lookup(
    batch: str = Query(..., min_length=1, max_length=120),
    include_demo: bool = Query(True),
) -> dict[str, Any]:
    conn = get_connection()
    try:
        alerts = fetch_all_alerts(conn, include_demo=include_demo)
        snap = conn.execute("SELECT MAX(version) FROM snapshots").fetchone()[0] or 1
    finally:
        conn.close()

    res = _enrich_match_payload(match_batch(batch, alerts))
    res["snapshot_version"] = snap
    res["disclaimer_en"] = STATUTORY_DISCLAIMER_EN
    res["disclaimer_hi"] = STATUTORY_DISCLAIMER_HI
    return res


@app.get("/api/alerts")
def api_alerts(
    q: str = Query("", max_length=160),
    category: str = Query("", max_length=32),
    state: str = Query("", max_length=80),
    lab_type: str = Query("", max_length=32),
    month: str = Query("", max_length=16),
    include_demo: bool = Query(True),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
) -> dict[str, Any]:
    conn = get_connection()
    try:
        res = query_alerts(
            conn,
            q=q,
            category=category,
            state=state,
            lab_type=lab_type,
            month=month,
            include_demo=include_demo,
            limit=limit,
            offset=offset,
        )
    finally:
        conn.close()

    for item in res["items"]:
        item["explanation"] = explain_alert(item)
    return res


@app.post("/api/scan/foil")
async def api_scan_foil(
    file: UploadFile = File(...),
    include_demo: bool = Query(True),
) -> dict[str, Any]:
    raw_bytes = await file.read(MAX_IMAGE_BYTES + 1)
    if len(raw_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds 8 MB maximum upload size.")
    try:
        ocr_res = scan_blister_foil(raw_bytes)
    except OverflowError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    conn = get_connection()
    try:
        alerts = fetch_all_alerts(conn, include_demo=include_demo)
        snap = conn.execute("SELECT MAX(version) FROM snapshots").fetchone()[0] or 1
    finally:
        conn.close()

    candidate_matches = []
    for cand in ocr_res.get("candidates", []):
        m = _enrich_match_payload(match_batch(cand, alerts, near_limit=3))
        candidate_matches.append(m)

    return {
        **ocr_res,
        "candidate_matches": candidate_matches,
        "snapshot_version": snap,
        "disclaimer_en": STATUTORY_DISCLAIMER_EN,
        "disclaimer_hi": STATUTORY_DISCLAIMER_HI,
    }


@app.post("/api/scan/qr-image")
async def api_scan_qr_image(
    file: UploadFile = File(...),
    include_demo: bool = Query(True),
) -> dict[str, Any]:
    raw_bytes = await file.read(MAX_IMAGE_BYTES + 1)
    if len(raw_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds 8 MB maximum upload size.")
    try:
        qr_res = decode_qr_from_image(raw_bytes)
    except OverflowError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not qr_res["decoded"]:
        return {**qr_res, "parsed_qr": None, "lookup": None}

    parsed = parse_carton_qr(qr_res["payload"])
    batch_norm = parsed.get("batch_no_norm") or ""
    lookup = None
    if batch_norm:
        conn = get_connection()
        try:
            alerts = fetch_all_alerts(conn, include_demo=include_demo)
        finally:
            conn.close()
        lookup = _enrich_match_payload(match_batch(parsed.get("batch_no_raw") or batch_norm, alerts))

    return {**qr_res, "parsed_qr": parsed, "lookup": lookup}


@app.post("/api/carton/parse")
def api_carton_parse(req: CartonParseRequest) -> dict[str, Any]:
    parsed = parse_carton_qr(req.raw_qr)
    lookup = None
    if parsed.get("batch_no_norm"):
        conn = get_connection()
        try:
            alerts = fetch_all_alerts(conn, include_demo=req.include_demo)
        finally:
            conn.close()
        lookup = _enrich_match_payload(
            match_batch(parsed.get("batch_no_raw") or parsed["batch_no_norm"], alerts)
        )
    return {"parsed_qr": parsed, "lookup": lookup}


@app.post("/api/carton/audit")
def api_carton_audit(req: CartonAuditRequest) -> dict[str, Any]:
    audit = audit_carton_vs_strip(req.carton_qr, req.batch_no, req.expiry)
    conn = get_connection()
    try:
        alerts = fetch_all_alerts(conn, include_demo=req.include_demo)
    finally:
        conn.close()

    strip_lookup = _enrich_match_payload(match_batch(req.batch_no, alerts))
    carton_batch = audit.get("carton_batch_raw") or audit.get("carton_batch_norm") or ""
    carton_lookup = _enrich_match_payload(match_batch(carton_batch, alerts)) if carton_batch else None

    return {
        **audit,
        "strip_lookup": strip_lookup,
        "carton_lookup": carton_lookup,
        "disclaimer_en": STATUTORY_DISCLAIMER_EN,
        "disclaimer_hi": STATUTORY_DISCLAIMER_HI,
    }


@app.post("/api/watch/check")
def api_watch_check(req: WatchCheckRequest) -> dict[str, Any]:
    conn = get_connection()
    try:
        alerts = fetch_all_alerts(conn, include_demo=req.include_demo)
        snap = conn.execute("SELECT MAX(version) FROM snapshots").fetchone()[0] or 1
        batch_dicts = [{"batch_no": b.batch_no, "label": b.label} for b in req.batches]
        saved_rows = upsert_watch_items(conn, req.watch_id, batch_dicts)

        now = utc_now_iso()
        results: list[dict[str, Any]] = []
        recalled_count = 0
        near_match_count = 0

        for sub in saved_rows:
            res = _enrich_match_payload(match_batch(sub["batch_no_raw"], alerts, near_limit=3))
            m_status = res["match_status"]
            best = res["best_match"]
            prev_status = sub.get("last_status") or "NOT_REPORTED"

            if m_status == "EXACT" and best:
                new_status = "RECALLED"
                recalled_count += 1
                alert_id = best["alert"]["id"]
            elif m_status == "NEAR_MATCH" and best:
                new_status = "NEAR_MATCH"
                near_match_count += 1
                alert_id = best["alert"]["id"]
            else:
                new_status = "NOT_REPORTED"
                alert_id = None

            conn.execute(
                "UPDATE watch_subs SET last_status = ?, last_matched_alert_id = ?, updated_at = ? WHERE id = ?",
                (new_status, alert_id, now, sub["id"]),
            )
            results.append(
                {
                    "batch_no_raw": sub["batch_no_raw"],
                    "batch_no_norm": sub["batch_no_norm"],
                    "label": sub["label"],
                    "status": new_status,
                    "previous_status": prev_status,
                    "newly_flipped": prev_status == "NOT_REPORTED" and new_status != "NOT_REPORTED",
                    "best_match": best,
                    "match_status": m_status,
                }
            )
        conn.commit()
    finally:
        conn.close()

    return {
        "watch_id": req.watch_id,
        "snapshot_version": snap,
        "checked_count": len(results),
        "recalled_count": recalled_count,
        "near_match_count": near_match_count,
        "items": results,
        "disclaimer_en": STATUTORY_DISCLAIMER_EN,
        "disclaimer_hi": STATUTORY_DISCLAIMER_HI,
    }


@app.get("/api/push/public-key")
def api_push_public_key() -> dict[str, Any]:
    vapid = ensure_vapid_keys()
    return {"public_key": vapid["public_key"], "subject": vapid["subject"], "source": vapid["source"]}


@app.post("/api/push/subscribe")
def api_push_subscribe(req: PushSubscribeRequest) -> dict[str, Any]:
    conn = get_connection()
    try:
        batch_dicts = [{"batch_no": b.batch_no, "label": b.label} for b in req.batches]
        updated = save_push_subscription(
            conn,
            req.watch_id,
            batch_dicts,
            req.subscription.endpoint,
            req.subscription.keys.p256dh,
            req.subscription.keys.auth,
        )
    finally:
        conn.close()
    return {"status": "subscribed", "watch_id": req.watch_id, "rows_updated": updated}


@app.post("/api/invoice/audit-csv")
async def api_invoice_audit_csv(
    file: UploadFile = File(...),
    include_demo: bool = Query(True),
) -> dict[str, Any]:
    raw_bytes = await file.read(MAX_CSV_BYTES + 1)
    if len(raw_bytes) > MAX_CSV_BYTES:
        raise HTTPException(status_code=413, detail="CSV file exceeds 2 MB limit.")
    try:
        parsed_rows = parse_csv_rows(raw_bytes)
        conn = get_connection()
        try:
            alerts = fetch_all_alerts(conn, include_demo=include_demo)
            snap = conn.execute("SELECT MAX(version) FROM snapshots").fetchone()[0] or 1
        finally:
            conn.close()
        result = audit_invoice_rows(parsed_rows, alerts)
        result["snapshot_version"] = snap
        return result
    except OverflowError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/invoice/audit-text")
def api_invoice_audit_text(req: InvoiceTextRequest) -> dict[str, Any]:
    try:
        parsed_rows = parse_text_rows(req.raw_text)
        conn = get_connection()
        try:
            alerts = fetch_all_alerts(conn, include_demo=req.include_demo)
            snap = conn.execute("SELECT MAX(version) FROM snapshots").fetchone()[0] or 1
        finally:
            conn.close()
        result = audit_invoice_rows(parsed_rows, alerts)
        result["snapshot_version"] = snap
        return result
    except OverflowError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/invoice/audit-image")
async def api_invoice_audit_image(
    file: UploadFile = File(...),
    include_demo: bool = Query(True),
) -> dict[str, Any]:
    raw_bytes = await file.read(MAX_IMAGE_BYTES + 1)
    if len(raw_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds 8 MB limit.")
    try:
        ocr = extract_text_from_document_image(raw_bytes)
    except OverflowError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not ocr["tesseract_available"] or not ocr["text"]:
        return {
            "tesseract_available": ocr["tesseract_available"],
            "ocr_text": ocr["text"],
            "preview_image": ocr["preview_image"],
            "message": ocr["message"],
            "summary": {
                "rows_audited": 0,
                "recalled_count": 0,
                "near_match_count": 0,
                "not_reported_count": 0,
                "quarantined_units": 0,
                "total_inr_at_risk": 0.0,
            },
            "rows": [],
        }

    try:
        parsed_rows = parse_text_rows(ocr["text"])
    except ValueError as exc:
        return {
            "tesseract_available": True,
            "ocr_text": ocr["text"],
            "preview_image": ocr["preview_image"],
            "message": str(exc),
            "summary": {
                "rows_audited": 0,
                "recalled_count": 0,
                "near_match_count": 0,
                "not_reported_count": 0,
                "quarantined_units": 0,
                "total_inr_at_risk": 0.0,
            },
            "rows": [],
        }

    conn = get_connection()
    try:
        alerts = fetch_all_alerts(conn, include_demo=include_demo)
        snap = conn.execute("SELECT MAX(version) FROM snapshots").fetchone()[0] or 1
    finally:
        conn.close()

    audited = audit_invoice_rows(parsed_rows, alerts)
    return {
        "tesseract_available": True,
        "ocr_text": ocr["text"],
        "preview_image": ocr["preview_image"],
        "message": ocr["message"],
        "snapshot_version": snap,
        **audited,
    }


@app.post("/api/pdf/quarantine-slip")
def api_pdf_quarantine_slip(req: PdfSlipRequest) -> Response:
    pdf_bytes = build_quarantine_slip_pdf(req.model_dump())
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="DawaKavach_Rule65_Quarantine_Slip.pdf"'},
    )


@app.post("/api/pdf/quarantine-html")
def api_pdf_quarantine_html(req: PdfSlipRequest) -> HTMLResponse:
    html_str = build_quarantine_html(req.model_dump())
    return HTMLResponse(content=html_str)


@app.post("/api/pdf/escalation-draft")
def api_pdf_escalation_draft(req: EscalationPdfRequest) -> Response:
    pdf_bytes = build_escalation_draft_pdf(req.model_dump())
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="DawaKavach_Escalation_Draft.pdf"'},
    )


@app.post("/api/simulate/late-state-alert")
def api_simulate_late_state_alert() -> dict[str, Any]:
    conn = get_connection()
    try:
        res = apply_late_state_simulation(conn)
    finally:
        conn.close()
    return res


@app.post("/api/simulate/reset")
def api_simulate_reset() -> dict[str, Any]:
    conn = get_connection()
    try:
        res = reset_simulation(conn)
    finally:
        conn.close()
    return res


# -------------------- PWA & Static Serving --------------------

@app.get("/sw.js")
def serve_sw() -> FileResponse:
    sw_path = FRONTEND_DIR / "sw.js"
    return FileResponse(
        path=str(sw_path),
        media_type="application/javascript",
        headers={"Service-Worker-Allowed": "/", "Cache-Control": "no-cache"},
    )


@app.get("/manifest.json")
def serve_manifest() -> FileResponse:
    return FileResponse(
        path=str(FRONTEND_DIR / "manifest.json"),
        media_type="application/manifest+json",
        headers={"Cache-Control": "no-cache"},
    )


if DEMO_ASSETS_DIR.is_dir():
    app.mount("/demo_assets", StaticFiles(directory=str(DEMO_ASSETS_DIR)), name="demo_assets")

if FRONTEND_DIR.is_dir():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
