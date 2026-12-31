"""Snapshot-versioned alert ingestion, CDSCO parser, retroactive watch sweep, and late-state simulation."""

from __future__ import annotations

import json
import logging
import sqlite3
from typing import Any

import requests
from bs4 import BeautifulSoup

from backend.config import CDSCO_PUBLIC_NSQ_URL, DATA_DIR
from backend.db import fetch_all_alerts, rebuild_fts, utc_now_iso
from backend.matcher import match_batch, normalize_batch
from backend.push_service import dispatch_push_for_matches
from backend.translator import explain_alert

logger = logging.getLogger(__name__)


def fetch_cdsco_live_alerts(timeout_sec: int = 8) -> list[dict[str, Any]]:
    """Attempt best-effort parse of CDSCO public NSQ HTML table; return [] gracefully if offline/changed."""
    try:
        resp = requests.get(
            CDSCO_PUBLIC_NSQ_URL,
            timeout=timeout_sec,
            headers={"User-Agent": "DawaKavach/1.0 (+https://dawakavach.local)"},
        )
        resp.raise_for_status()
        soup = BeautifulSoup(resp.text, "html.parser")
        table = soup.find("table")
        if not table:
            return []
        rows = table.find_all("tr")
        parsed: list[dict[str, Any]] = []
        for tr in rows[1:]:
            cols = [td.get_text(" ", strip=True) for td in tr.find_all("td")]
            if len(cols) < 5:
                continue
            batch_raw = cols[2] if len(cols) > 2 else ""
            if not normalize_batch(batch_raw):
                continue
            parsed.append(
                {
                    "batch_no_raw": batch_raw,
                    "molecule": cols[1] if len(cols) > 1 else "Unknown",
                    "brand_name": cols[1] if len(cols) > 1 else "Unknown",
                    "manufacturer": cols[3] if len(cols) > 3 else "See CDSCO Notice",
                    "mfg_exp": cols[4] if len(cols) > 4 else "See Notice",
                    "category": "NSQ",
                    "lab_source": cols[5] if len(cols) > 5 else "CDSCO Public NSQ",
                    "lab_type": "CENTRAL",
                    "state_ut": "Central / National",
                    "failed_tests": cols[6] if len(cols) > 6 else "Quality Standard Failure",
                    "reported_month": utc_now_iso()[:7],
                    "source_url": CDSCO_PUBLIC_NSQ_URL,
                    "remarks": "Parsed from CDSCO Public NSQ endpoint",
                    "is_demo": 0,
                }
            )
        return parsed
    except Exception as exc:
        logger.info("CDSCO live fetch skipped/offline fallback (%s)", exc)
        return []


def recompute_state_delay_stats(conn: sqlite3.Connection) -> None:
    """Refresh state_delay_stats counts & latest months while keeping illustrative benchmark lag baselines."""
    now = utc_now_iso()
    baseline_benchmarks = [
        {"state_ut": "Central Lab (Average)", "avg_delay_days": 28.0, "median_delay_days": 24.0, "risk_tier": "LOW"},
        {"state_ut": "Maharashtra", "avg_delay_days": 34.0, "median_delay_days": 30.0, "risk_tier": "LOW"},
        {"state_ut": "Gujarat", "avg_delay_days": 36.0, "median_delay_days": 31.0, "risk_tier": "LOW"},
        {"state_ut": "Tamil Nadu", "avg_delay_days": 39.0, "median_delay_days": 35.0, "risk_tier": "MODERATE"},
        {"state_ut": "Himachal Pradesh", "avg_delay_days": 44.0, "median_delay_days": 40.0, "risk_tier": "MODERATE"},
        {"state_ut": "Delhi", "avg_delay_days": 46.0, "median_delay_days": 42.0, "risk_tier": "MODERATE"},
        {"state_ut": "Uttar Pradesh", "avg_delay_days": 68.0, "median_delay_days": 61.0, "risk_tier": "HIGH"},
        {"state_ut": "Bihar", "avg_delay_days": 79.0, "median_delay_days": 72.0, "risk_tier": "HIGH"},
    ]

    counts_by_state = {
        r["state_ut"]: (r["cnt"], r["latest_month"])
        for r in conn.execute(
            "SELECT state_ut, COUNT(*) AS cnt, MAX(reported_month) AS latest_month FROM nsq_alerts GROUP BY state_ut"
        ).fetchall()
    }
    central_cnt, central_month = conn.execute(
        "SELECT COUNT(*) AS cnt, COALESCE(MAX(reported_month), '2026-11') AS latest_month FROM nsq_alerts WHERE lab_type = 'CENTRAL'"
    ).fetchone()

    conn.execute("DELETE FROM state_delay_stats")
    seen_states: set[str] = set()

    for b in baseline_benchmarks:
        st = b["state_ut"]
        seen_states.add(st)
        if st == "Central Lab (Average)":
            cnt, l_month = central_cnt, central_month
        else:
            cnt, l_month = counts_by_state.get(st, (0, "2026-11"))
        conn.execute(
            """
            INSERT INTO state_delay_stats (state_ut, avg_delay_days, median_delay_days, alert_count, last_reported_month, risk_tier, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (st, b["avg_delay_days"], b["median_delay_days"], cnt, l_month or "2026-11", b["risk_tier"], now),
        )

    for st, (cnt, l_month) in counts_by_state.items():
        if st in seen_states:
            continue
        conn.execute(
            """
            INSERT INTO state_delay_stats (state_ut, avg_delay_days, median_delay_days, alert_count, last_reported_month, risk_tier, updated_at)
            VALUES (?, 45.0, 41.0, ?, ?, 'MODERATE', ?)
            """,
            (st, cnt, l_month or "2026-11", now),
        )

    conn.commit()


def sweep_watchlist(conn: sqlite3.Connection, snapshot_version: int) -> dict[str, Any]:
    """Re-check all watch_subs against current nsq_alerts and trigger push events for newly matched batches."""
    alerts = fetch_all_alerts(conn, include_demo=True)
    subs = [
        dict(r)
        for r in conn.execute("SELECT * FROM watch_subs WHERE batch_no_norm != '__DEVICE__'").fetchall()
    ]
    now = utc_now_iso()
    newly_matched_for_push: list[dict[str, Any]] = []
    all_flagged: list[dict[str, Any]] = []

    for sub in subs:
        res = match_batch(sub["batch_no_raw"], alerts, near_limit=3)
        status = res["match_status"]
        best = res["best_match"]
        prev_status = sub.get("last_status") or "NOT_REPORTED"

        if status in ("EXACT", "NEAR_MATCH") and best:
            alert = best["alert"]
            new_status = "RECALLED" if status == "EXACT" else "NEAR_MATCH"
            conn.execute(
                """
                UPDATE watch_subs
                SET last_status = ?, last_matched_alert_id = ?, updated_at = ?
                WHERE id = ?
                """,
                (new_status, alert["id"], now, sub["id"]),
            )
            item_info = {
                "watch_id": sub["watch_id"],
                "batch_no_raw": sub["batch_no_raw"],
                "batch_no_norm": sub["batch_no_norm"],
                "label": sub["label"],
                "status": new_status,
                "previous_status": prev_status,
                "newly_flipped": prev_status == "NOT_REPORTED",
                "alert": alert,
                "explanation": explain_alert(alert),
                "char_diff": best["char_diff"],
            }
            all_flagged.append(item_info)
            if prev_status == "NOT_REPORTED":
                newly_matched_for_push.append({"watch_sub": sub, "alert": alert})
        else:
            conn.execute(
                "UPDATE watch_subs SET last_status = 'NOT_REPORTED', last_matched_alert_id = NULL, updated_at = ? WHERE id = ?",
                (now, sub["id"]),
            )

    conn.commit()
    push_events = dispatch_push_for_matches(conn, newly_matched_for_push, snapshot_version)
    return {
        "swept_count": len(subs),
        "flagged_count": len(all_flagged),
        "newly_flipped_count": len(newly_matched_for_push),
        "flagged_items": all_flagged,
        "push_events": push_events,
    }


def apply_late_state_simulation(conn: sqlite3.Connection) -> dict[str, Any]:
    """Ingest data/late_state_batch.json as Month+1 snapshot, log diffs, and retroactively sweep watch_subs."""
    late_path = DATA_DIR / "late_state_batch.json"
    records = json.loads(late_path.read_text(encoding="utf-8"))
    now = utc_now_iso()

    max_ver = conn.execute("SELECT COALESCE(MAX(version), 1) FROM snapshots").fetchone()[0]
    existing_sim = conn.execute(
        "SELECT version FROM snapshots WHERE source_type = 'SIMULATED_LATE_STATE' ORDER BY version DESC LIMIT 1"
    ).fetchone()

    if existing_sim:
        # Already simulated; still re-sweep watchlist so user gets immediate results
        ver = existing_sim["version"]
        sweep = sweep_watchlist(conn, ver)
        return {
            "already_applied": True,
            "snapshot_version": ver,
            "added_count": 0,
            "sweep": sweep,
        }

    new_ver = int(max_ver) + 1
    added_rows: list[dict[str, Any]] = []

    for rec in records:
        norm = normalize_batch(rec["batch_no_raw"])
        cur = conn.execute(
            """
            INSERT INTO nsq_alerts (
                batch_no_raw, batch_no_norm, molecule, brand_name, manufacturer, mfg_exp,
                category, lab_source, lab_type, state_ut, failed_tests, reported_month,
                source_url, remarks, is_demo, snapshot_version, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                rec["batch_no_raw"],
                norm,
                rec["molecule"],
                rec["brand_name"],
                rec["manufacturer"],
                rec["mfg_exp"],
                rec["category"],
                rec["lab_source"],
                rec["lab_type"],
                rec["state_ut"],
                rec["failed_tests"],
                rec["reported_month"],
                rec.get("source_url", CDSCO_PUBLIC_NSQ_URL),
                rec.get("remarks", "Simulated Month+1 delayed State Lab alert"),
                int(rec.get("is_demo", 1)),
                new_ver,
                now,
            ),
        )
        alert_id = cur.lastrowid
        conn.execute(
            """
            INSERT INTO diff_log (snapshot_version, alert_id, batch_no_norm, change_type, detected_at)
            VALUES (?, ?, ?, 'ADDED', ?)
            """,
            (new_ver, alert_id, norm, now),
        )
        added_rows.append({"id": alert_id, "batch_no_raw": rec["batch_no_raw"], "batch_no_norm": norm})

    total_records = conn.execute("SELECT COUNT(*) FROM nsq_alerts").fetchone()[0]
    conn.execute(
        """
        INSERT INTO snapshots (version, label, source_type, record_count, new_count, notes, created_at)
        VALUES (?, ?, 'SIMULATED_LATE_STATE', ?, ?, ?, ?)
        """,
        (
            new_ver,
            f"Month+1 State Lab Addendum (v{new_ver})",
            total_records,
            len(added_rows),
            "Simulated delayed State Drug Lab batch upload demonstrating retroactive household/chemist push alert.",
            now,
        ),
    )
    conn.commit()
    recompute_state_delay_stats(conn)
    sweep = sweep_watchlist(conn, new_ver)

    return {
        "already_applied": False,
        "snapshot_version": new_ver,
        "added_count": len(added_rows),
        "added_batches": added_rows,
        "sweep": sweep,
    }


def reset_simulation(conn: sqlite3.Connection) -> dict[str, Any]:
    """Remove simulated Month+1 snapshot rows, restore baseline v1, reset watch statuses, rebuild FTS5."""
    sim_versions = [
        r["version"]
        for r in conn.execute(
            "SELECT version FROM snapshots WHERE source_type = 'SIMULATED_LATE_STATE'"
        ).fetchall()
    ]
    deleted_alerts = 0
    if sim_versions:
        placeholders = ",".join("?" for _ in sim_versions)
        cur = conn.execute(
            f"DELETE FROM nsq_alerts WHERE snapshot_version IN ({placeholders})",
            sim_versions,
        )
        deleted_alerts = cur.rowcount
        conn.execute(f"DELETE FROM diff_log WHERE snapshot_version IN ({placeholders})", sim_versions)
        conn.execute(f"DELETE FROM snapshots WHERE version IN ({placeholders})", sim_versions)

    # Clear simulation push events & reset watch_subs matched status against baseline v1
    conn.execute("DELETE FROM push_events WHERE event_type IN ('MATCH_DETECTED', 'DRY_RUN', 'DELIVERED', 'FAILED')")
    now = utc_now_iso()
    conn.execute(
        "UPDATE watch_subs SET last_status = 'NOT_REPORTED', last_matched_alert_id = NULL, updated_at = ?",
        (now,),
    )
    conn.commit()

    rebuild_fts(conn)
    recompute_state_delay_stats(conn)
    # Re-evaluate watchlist quietly against baseline v1 (without firing simulated push spam)
    alerts = fetch_all_alerts(conn, include_demo=True)
    subs = [
        dict(r)
        for r in conn.execute("SELECT * FROM watch_subs WHERE batch_no_norm != '__DEVICE__'").fetchall()
    ]
    for sub in subs:
        res = match_batch(sub["batch_no_raw"], alerts, near_limit=1)
        if res["match_status"] in ("EXACT", "NEAR_MATCH") and res["best_match"]:
            st = "RECALLED" if res["match_status"] == "EXACT" else "NEAR_MATCH"
            conn.execute(
                "UPDATE watch_subs SET last_status = ?, last_matched_alert_id = ?, updated_at = ? WHERE id = ?",
                (st, res["best_match"]["alert"]["id"], now, sub["id"]),
            )
    conn.commit()

    return {
        "reset": True,
        "deleted_simulated_alerts": deleted_alerts,
        "restored_snapshot_version": 1,
    }
