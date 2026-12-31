"""Idempotent SQLite + FTS5 database seeder for DawaKavach."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

from backend.config import CDSCO_PUBLIC_NSQ_URL, DATA_DIR, DB_PATH
from backend.db import get_connection, init_schema, rebuild_fts, utc_now_iso
from backend.matcher import normalize_batch
from backend.sync_worker import recompute_state_delay_stats


def seed_database(
    conn: sqlite3.Connection | None = None,
    db_path: Path | None = None,
    force_reset: bool = False,
) -> dict[str, Any]:
    """Populate alerts, snapshots, diff_log, FTS5, and state_delay_stats idempotently."""
    owns_conn = conn is None
    if conn is None:
        conn = get_connection(db_path or DB_PATH)

    try:
        init_schema(conn)
        existing_count = conn.execute("SELECT COUNT(*) FROM nsq_alerts").fetchone()[0]
        if existing_count > 0 and not force_reset:
            recompute_state_delay_stats(conn)
            return {"seeded": False, "existing_count": existing_count}

        if force_reset:
            conn.execute("DELETE FROM diff_log")
            conn.execute("DELETE FROM snapshots")
            conn.execute("DELETE FROM nsq_alerts")
            conn.execute("DELETE FROM state_delay_stats")
            conn.commit()

        seed_path = DATA_DIR / "seed_cdsco_alerts.json"
        records = json.loads(seed_path.read_text(encoding="utf-8"))
        now = utc_now_iso()

        inserted_ids: list[tuple[int, str]] = []
        for rec in records:
            norm = normalize_batch(rec["batch_no_raw"])
            cur = conn.execute(
                """
                INSERT INTO nsq_alerts (
                    batch_no_raw, batch_no_norm, molecule, brand_name, manufacturer, mfg_exp,
                    category, lab_source, lab_type, state_ut, failed_tests, reported_month,
                    source_url, remarks, is_demo, snapshot_version, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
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
                    rec.get("remarks", ""),
                    int(rec.get("is_demo", 1)),
                    now,
                ),
            )
            inserted_ids.append((cur.lastrowid, norm))

        conn.execute(
            """
            INSERT OR REPLACE INTO snapshots (version, label, source_type, record_count, new_count, notes, created_at)
            VALUES (1, 'Baseline CDSCO & State Lab Snapshot (v1)', 'SEED', ?, ?, ?, ?)
            """,
            (
                len(inserted_ids),
                len(inserted_ids),
                "Initial seed snapshot containing reference record 56002222 and labeled synthetic demo alerts.",
                now,
            ),
        )
        for alert_id, norm in inserted_ids:
            conn.execute(
                """
                INSERT INTO diff_log (snapshot_version, alert_id, batch_no_norm, change_type, detected_at)
                VALUES (1, ?, ?, 'ADDED', ?)
                """,
                (alert_id, norm, now),
            )

        conn.commit()
        rebuild_fts(conn)
        recompute_state_delay_stats(conn)
        return {"seeded": True, "inserted_count": len(inserted_ids)}
    finally:
        if owns_conn:
            conn.close()


if __name__ == "__main__":
    summary = seed_database()
    print("DawaKavach DB seed:", json.dumps(summary))
