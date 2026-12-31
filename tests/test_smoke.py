"""End-to-end verification tests for DawaKavach."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.config import DEMO_ASSETS_DIR, RUNTIME_DIR  # noqa: E402
from backend.db import ensure_db_ready, get_connection  # noqa: E402
from backend.main import app  # noqa: E402


def _ensure_ready():
    ensure_db_ready()


def test_database_tables_present():
    _ensure_ready()
    conn = get_connection()
    try:
        names = {
            r["name"]
            for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')"
            ).fetchall()
        }
    finally:
        conn.close()

    expected = {
        "nsq_alerts",
        "alerts_fts",
        "snapshots",
        "diff_log",
        "watch_subs",
        "push_events",
        "state_delay_stats",
    }
    assert expected.issubset(names)
    assert (RUNTIME_DIR / "alerts.db").is_file()


def test_health_stats_glossary_alerts():
    with TestClient(app) as client:
        r = client.get("/api/health")
        assert r.status_code == 200
        health = r.json()
        assert health["status"] == "ok"
        assert health["alert_count"] >= 20

        r_stats = client.get("/api/stats")
        assert r_stats.status_code == 200
        stats = r_stats.json()
        assert stats["total_alerts"] >= 20
        assert len(stats["state_delay_stats"]) >= 6

        r_gloss = client.get("/api/glossary")
        assert r_gloss.status_code == 200
        terms = {t["key"] for t in r_gloss.json()["terms"]}
        assert {"dissolution", "assay", "sterility", "endotoxin", "uniformity", "clarity", "pH", "appearance"} == terms

        r_alerts = client.get("/api/alerts?q=Aspirin")
        assert r_alerts.status_code == 200
        assert r_alerts.json()["total"] >= 1


def test_exact_and_weighted_fuzzy_lookup():
    with TestClient(app) as client:
        r_exact = client.get("/api/lookup", params={"batch": "56002222"})
        assert r_exact.status_code == 200
        d_exact = r_exact.json()
        assert d_exact["match_status"] == "EXACT"
        assert "Aspirin" in d_exact["exact_matches"][0]["alert"]["molecule"]

        r_fuzzy = client.get("/api/lookup", params={"batch": "B.No: DEM0-P4O1"})
        assert r_fuzzy.status_code == 200
        d_fuzzy = r_fuzzy.json()
        assert d_fuzzy["match_status"] == "NEAR_MATCH"
        best = d_fuzzy["best_match"]
        assert best["alert"]["batch_no_norm"] == "DEMOP401"
        assert best["distance"] < 0.5  # two O<->0 substitutions = 0.30
        confused_ops = [op for op in best["char_diff"] if op["op"] == "confused"]
        assert len(confused_ops) == 2


def test_scan_foil_and_invalid_uploads():
    foil_path = DEMO_ASSETS_DIR / "sample_blister_foil.png"
    assert foil_path.is_file()

    with TestClient(app) as client:
        with foil_path.open("rb") as fh:
            r = client.post("/api/scan/foil", files={"file": ("sample_blister_foil.png", fh, "image/png")})
        assert r.status_code == 200
        body = r.json()
        assert body["preview_image"].startswith("data:image/png;base64,")
        assert "tesseract_available" in body

        # Invalid image bytes -> 400
        r_bad = client.post("/api/scan/foil", files={"file": ("bad.png", b"not-an-image", "image/png")})
        assert r_bad.status_code == 400

        # Oversized image (>8MB) -> 413
        r_big = client.post("/api/scan/foil", files={"file": ("big.png", b"0" * (8 * 1024 * 1024 + 10), "image/png")})
        assert r_big.status_code == 413


def test_carton_parse_and_red_mismatch_audit():
    full_qr = (
        "(01)08901234567892(10)DEMO-P401(17)270200(11)250301(21)DKV-99881234|"
        "GENERIC:Pantoprazole 40 mg + Domperidone 30 mg SR|BRAND:PanDom-SR 40|"
        "MANUFACTURER:Kavach Demo Labs Pvt. Ltd.|LICENSE_NO:UK/SC/P-2021/441"
    )
    with TestClient(app) as client:
        r_parse = client.post("/api/carton/parse", json={"raw_qr": full_qr})
        assert r_parse.status_code == 200
        gsr = r_parse.json()["parsed_qr"]["gsr_compliance"]
        assert gsr["present_count"] == 9
        assert gsr["is_complete"] is True

        r_red = client.post(
            "/api/carton/audit",
            json={"carton_qr": full_qr, "batch_no": "56002222", "expiry": "2026-12"},
        )
        assert r_red.status_code == 200
        assert r_red.json()["verdict"] == "RED"
        assert r_red.json()["batch_comparison"] == "HARD_MISMATCH"


def test_invoice_audit_csv_and_text():
    csv_path = DEMO_ASSETS_DIR / "sample_invoice.csv"
    assert csv_path.is_file()

    with TestClient(app) as client:
        with csv_path.open("rb") as fh:
            r_csv = client.post("/api/invoice/audit-csv", files={"file": ("sample_invoice.csv", fh, "text/csv")})
        assert r_csv.status_code == 200
        s = r_csv.json()["summary"]
        assert s["rows_audited"] == 6
        assert s["recalled_count"] >= 2
        # 24 * 18.50 + 15 * 148.00 = 444 + 2220 = 2664.0
        assert s["total_inr_at_risk"] >= 2664.0

        r_txt = client.post(
            "/api/invoice/audit-text",
            json={"raw_text": "batch,product,qty,mrp\n56002222,Aspirin,10,20.0\nSAFE-999,SafeTab,5,50.0"},
        )
        assert r_txt.status_code == 200
        assert r_txt.json()["summary"]["total_inr_at_risk"] == 200.0


def test_pdfs_and_xss_xml_escaping():
    malicious = '<script>alert("xss")</script> & "test"'
    payload = {
        "shop_name": malicious,
        "supplier_name": "Test & Co <Ltd>",
        "invoice_no": "INV&1",
        "snapshot_version": 1,
        "rows": [
            {
                "batch_no_raw": "56002222",
                "product": malicious,
                "manufacturer": "Mfr & Sons",
                "qty": 5,
                "mrp": 18.5,
                "audit_status": "EXACT_RECALL",
                "matched_alert": {
                    "category": "NSQ",
                    "failed_tests": "Dissolution & <pH>",
                },
            }
        ],
    }

    with TestClient(app) as client:
        r_slip = client.post("/api/pdf/quarantine-slip", json=payload)
        assert r_slip.status_code == 200
        assert r_slip.content[:4] == b"%PDF"
        assert len(r_slip.content) > 1000

        r_html = client.post("/api/pdf/quarantine-html", json=payload)
        assert r_html.status_code == 200
        html_text = r_html.text
        assert "<script>" not in html_text
        assert "&lt;script&gt;" in html_text
        assert "दवा कवच" in html_text

        r_esc = client.post(
            "/api/pdf/escalation-draft",
            json={
                "batch_no": "56002222",
                "brand_name": malicious,
                "failed_tests": "Dissolution & <Assay>",
                "alert": {"category": "NSQ", "state_ut": "West Bengal"},
            },
        )
        assert r_esc.status_code == 200
        assert r_esc.content[:4] == b"%PDF"


def test_retroactive_recall_simulation_loop_and_pwa_routes():
    watch_id = "pytest-watch-0001"
    with TestClient(app) as client:
        # Ensure clean baseline first
        client.post("/api/simulate/reset")

        r_watch = client.post(
            "/api/watch/check",
            json={
                "watch_id": watch_id,
                "batches": [
                    {"batch_no": "BT-26K409", "label": "ZithroKure Strip"},
                    {"batch_no": "DEMO-A14", "label": "AmoxiKid Syrup"},
                ],
            },
        )
        assert r_watch.status_code == 200
        items_before = {it["batch_no_norm"]: it["status"] for it in r_watch.json()["items"]}
        assert items_before["BT26K409"] == "NOT_REPORTED"
        assert items_before["DEMOA14"] == "NOT_REPORTED"

        # Simulate Month+1 State Lab upload
        r_sim = client.post("/api/simulate/late-state-alert")
        assert r_sim.status_code == 200
        sim_data = r_sim.json()
        assert sim_data["snapshot_version"] >= 2
        flagged_norms = {it["batch_no_norm"] for it in sim_data["sweep"]["flagged_items"]}
        assert {"BT26K409", "DEMOA14"}.issubset(flagged_norms)

        # Verify diff_log and push_events recorded
        conn = get_connection()
        try:
            diff_cnt = conn.execute(
                "SELECT COUNT(*) FROM diff_log WHERE snapshot_version = ?",
                (sim_data["snapshot_version"],),
            ).fetchone()[0]
            push_cnt = conn.execute(
                "SELECT COUNT(*) FROM push_events WHERE watch_id = ? AND batch_no_norm IN ('BT26K409', 'DEMOA14')",
                (watch_id,),
            ).fetchone()[0]
        finally:
            conn.close()
        assert diff_cnt >= 2
        assert push_cnt >= 2

        # Reset simulation back to baseline v1
        r_reset = client.post("/api/simulate/reset")
        assert r_reset.status_code == 200
        assert r_reset.json()["restored_snapshot_version"] == 1

        r_watch_after = client.post(
            "/api/watch/check",
            json={
                "watch_id": watch_id,
                "batches": [
                    {"batch_no": "BT-26K409"},
                    {"batch_no": "DEMO-A14"},
                ],
            },
        )
        items_after = {it["batch_no_norm"]: it["status"] for it in r_watch_after.json()["items"]}
        assert items_after["BT26K409"] == "NOT_REPORTED"
        assert items_after["DEMOA14"] == "NOT_REPORTED"

        # PWA shell & icons
        assert client.get("/").status_code == 200
        r_man = client.get("/manifest.json")
        assert r_man.status_code == 200
        assert json.loads(r_man.text)["theme_color"] == "#0F5B56"
        r_sw = client.get("/sw.js")
        assert r_sw.status_code == 200
        assert r_sw.headers.get("service-worker-allowed") == "/"
        assert client.get("/icons/icon-192.png").status_code == 200
        assert client.get("/icons/icon-512.png").status_code == 200
        assert client.get("/icons/favicon.svg").status_code == 200
