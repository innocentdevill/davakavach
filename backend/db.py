"""SQLite + FTS5 database layer for DawaKavach."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from backend.config import DB_PATH
from backend.matcher import normalize_batch

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS nsq_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_no_raw TEXT NOT NULL,
    batch_no_norm TEXT NOT NULL,
    molecule TEXT NOT NULL,
    brand_name TEXT NOT NULL,
    manufacturer TEXT NOT NULL,
    mfg_exp TEXT NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('NSQ', 'MISBRANDED', 'SPURIOUS')),
    lab_source TEXT NOT NULL,
    lab_type TEXT NOT NULL CHECK(lab_type IN ('CENTRAL', 'STATE')),
    state_ut TEXT NOT NULL,
    failed_tests TEXT NOT NULL,
    reported_month TEXT NOT NULL,
    source_url TEXT NOT NULL,
    remarks TEXT NOT NULL DEFAULT '',
    is_demo INTEGER NOT NULL DEFAULT 0,
    snapshot_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nsq_batch_norm ON nsq_alerts(batch_no_norm);
CREATE INDEX IF NOT EXISTS idx_nsq_category ON nsq_alerts(category);
CREATE INDEX IF NOT EXISTS idx_nsq_state_ut ON nsq_alerts(state_ut);
CREATE INDEX IF NOT EXISTS idx_nsq_reported_month ON nsq_alerts(reported_month);
CREATE INDEX IF NOT EXISTS idx_nsq_is_demo ON nsq_alerts(is_demo);

CREATE VIRTUAL TABLE IF NOT EXISTS alerts_fts USING fts5(
    batch_no_raw,
    batch_no_norm,
    molecule,
    brand_name,
    manufacturer,
    failed_tests,
    state_ut,
    remarks,
    content='nsq_alerts',
    content_rowid='id'
);

CREATE TRIGGER IF NOT EXISTS nsq_alerts_ai AFTER INSERT ON nsq_alerts BEGIN
    INSERT INTO alerts_fts(rowid, batch_no_raw, batch_no_norm, molecule, brand_name, manufacturer, failed_tests, state_ut, remarks)
    VALUES (new.id, new.batch_no_raw, new.batch_no_norm, new.molecule, new.brand_name, new.manufacturer, new.failed_tests, new.state_ut, new.remarks);
END;

CREATE TRIGGER IF NOT EXISTS nsq_alerts_ad AFTER DELETE ON nsq_alerts BEGIN
    INSERT INTO alerts_fts(alerts_fts, rowid, batch_no_raw, batch_no_norm, molecule, brand_name, manufacturer, failed_tests, state_ut, remarks)
    VALUES ('delete', old.id, old.batch_no_raw, old.batch_no_norm, old.molecule, old.brand_name, old.manufacturer, old.failed_tests, old.state_ut, old.remarks);
END;

CREATE TRIGGER IF NOT EXISTS nsq_alerts_au AFTER UPDATE ON nsq_alerts BEGIN
    INSERT INTO alerts_fts(alerts_fts, rowid, batch_no_raw, batch_no_norm, molecule, brand_name, manufacturer, failed_tests, state_ut, remarks)
    VALUES ('delete', old.id, old.batch_no_raw, old.batch_no_norm, old.molecule, old.brand_name, old.manufacturer, old.failed_tests, old.state_ut, old.remarks);
    INSERT INTO alerts_fts(rowid, batch_no_raw, batch_no_norm, molecule, brand_name, manufacturer, failed_tests, state_ut, remarks)
    VALUES (new.id, new.batch_no_raw, new.batch_no_norm, new.molecule, new.brand_name, new.manufacturer, new.failed_tests, new.state_ut, new.remarks);
END;

CREATE TABLE IF NOT EXISTS snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version INTEGER UNIQUE NOT NULL,
    label TEXT NOT NULL,
    source_type TEXT NOT NULL CHECK(source_type IN ('SEED', 'SYNC', 'SIMULATED_LATE_STATE')),
    record_count INTEGER NOT NULL,
    new_count INTEGER NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS diff_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    snapshot_version INTEGER NOT NULL,
    alert_id INTEGER NOT NULL,
    batch_no_norm TEXT NOT NULL,
    change_type TEXT NOT NULL CHECK(change_type IN ('ADDED', 'UPDATED')),
    detected_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watch_subs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    watch_id TEXT NOT NULL,
    batch_no_raw TEXT NOT NULL,
    batch_no_norm TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    push_endpoint TEXT,
    push_p256dh TEXT,
    push_auth TEXT,
    last_status TEXT NOT NULL DEFAULT 'NOT_REPORTED',
    last_matched_alert_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(watch_id, batch_no_norm)
);

CREATE TABLE IF NOT EXISTS push_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    watch_id TEXT NOT NULL,
    batch_no_norm TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK(event_type IN ('SUBSCRIBE', 'MATCH_DETECTED', 'DELIVERED', 'DRY_RUN', 'FAILED')),
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS state_delay_stats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    state_ut TEXT UNIQUE NOT NULL,
    avg_delay_days REAL NOT NULL,
    median_delay_days REAL NOT NULL,
    alert_count INTEGER NOT NULL,
    last_reported_month TEXT NOT NULL,
    risk_tier TEXT NOT NULL CHECK(risk_tier IN ('LOW', 'MODERATE', 'HIGH')),
    updated_at TEXT NOT NULL
);
"""


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def get_connection(db_path: Path | None = None) -> sqlite3.Connection:
    """Open SQLite connection with WAL mode and Row factory."""
    path = db_path or DB_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_schema(conn: sqlite3.Connection) -> None:
    """Create database tables, indexes, FTS5 table, and triggers idempotently."""
    conn.executescript(SCHEMA_SQL)
    conn.commit()


def rebuild_fts(conn: sqlite3.Connection) -> None:
    """Rebuild FTS5 index from nsq_alerts."""
    conn.execute("INSERT INTO alerts_fts(alerts_fts) VALUES('rebuild');")
    conn.commit()


def ensure_db_ready(db_path: Path | None = None) -> None:
    """Ensure schema exists and auto-seed if nsq_alerts is empty."""
    conn = get_connection(db_path)
    try:
        init_schema(conn)
        count = conn.execute("SELECT COUNT(*) FROM nsq_alerts").fetchone()[0]
        if count == 0:
            from data.seed_db import seed_database
            seed_database(conn=conn)
    finally:
        conn.close()


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    """Convert a sqlite3.Row to a plain dictionary."""
    if row is None:
        return None
    return dict(row)


def fetch_all_alerts(conn: sqlite3.Connection, include_demo: bool = True) -> list[dict[str, Any]]:
    """Fetch all alerts ordered by snapshot_version desc, id asc."""
    if include_demo:
        rows = conn.execute(
            "SELECT * FROM nsq_alerts ORDER BY snapshot_version DESC, id ASC"
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM nsq_alerts WHERE is_demo = 0 ORDER BY snapshot_version DESC, id ASC"
        ).fetchall()
    return [dict(r) for r in rows]


def _build_fts_match_expr(q: str) -> str:
    tokens = [t.strip().replace('"', "") for t in q.split() if t.strip()]
    if not tokens:
        return ""
    return " AND ".join(f'"{tok}"*' for tok in tokens)


def query_alerts(
    conn: sqlite3.Connection,
    *,
    q: str = "",
    category: str = "",
    state: str = "",
    lab_type: str = "",
    month: str = "",
    include_demo: bool = True,
    limit: int = 50,
    offset: int = 0,
) -> dict[str, Any]:
    """Query alerts using FTS5 full-text search and structured filters."""
    where_clauses: list[str] = []
    params: list[Any] = []
    join_fts = False

    q_clean = (q or "").strip()
    if q_clean:
        fts_expr = _build_fts_match_expr(q_clean)
        if fts_expr:
            join_fts = True
            where_clauses.append("alerts_fts MATCH ?")
            params.append(fts_expr)

    if category:
        where_clauses.append("a.category = ?")
        params.append(category.strip().upper())

    if state:
        where_clauses.append("LOWER(a.state_ut) = LOWER(?)")
        params.append(state.strip())

    if lab_type:
        where_clauses.append("a.lab_type = ?")
        params.append(lab_type.strip().upper())

    if month:
        where_clauses.append("a.reported_month = ?")
        params.append(month.strip())

    if not include_demo:
        where_clauses.append("a.is_demo = 0")

    where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""

    if join_fts:
        base_from = "FROM nsq_alerts a JOIN alerts_fts ON alerts_fts.rowid = a.id"
        order_sql = "ORDER BY bm25(alerts_fts), a.id DESC"
    else:
        base_from = "FROM nsq_alerts a"
        order_sql = "ORDER BY a.snapshot_version DESC, a.reported_month DESC, a.id ASC"

    try:
        total = conn.execute(f"SELECT COUNT(*) {base_from} {where_sql}", params).fetchone()[0]
        rows = conn.execute(
            f"SELECT a.* {base_from} {where_sql} {order_sql} LIMIT ? OFFSET ?",
            [*params, limit, offset],
        ).fetchall()
    except sqlite3.OperationalError:
        # Fallback to LIKE search if FTS query contains syntax edge-cases
        like_clauses = [c for c in where_clauses if "MATCH" not in c]
        like_params = [p for c, p in zip(where_clauses, params) if "MATCH" not in c]
        if q_clean:
            like = f"%{q_clean}%"
            like_clauses.append(
                "(a.batch_no_raw LIKE ? OR a.batch_no_norm LIKE ? OR a.molecule LIKE ? OR "
                "a.brand_name LIKE ? OR a.manufacturer LIKE ? OR a.failed_tests LIKE ? OR a.state_ut LIKE ?)"
            )
            like_params.extend([like] * 7)
        like_where = f"WHERE {' AND '.join(like_clauses)}" if like_clauses else ""
        total = conn.execute(f"SELECT COUNT(*) FROM nsq_alerts a {like_where}", like_params).fetchone()[0]
        rows = conn.execute(
            f"SELECT a.* FROM nsq_alerts a {like_where} ORDER BY a.snapshot_version DESC, a.id ASC LIMIT ? OFFSET ?",
            [*like_params, limit, offset],
        ).fetchall()

    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "items": [dict(r) for r in rows],
    }


def upsert_watch_items(
    conn: sqlite3.Connection,
    watch_id: str,
    batches: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Upsert anonymous watched strips for a client watch_id."""
    now = utc_now_iso()
    saved: list[dict[str, Any]] = []
    for item in batches:
        raw = str(item.get("batch_no") or item.get("batch_no_raw") or "").strip()
        norm = normalize_batch(raw)
        if not norm:
            continue
        label = str(item.get("label") or "").strip()[:120]
        conn.execute(
            """
            INSERT INTO watch_subs (watch_id, batch_no_raw, batch_no_norm, label, last_status, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'NOT_REPORTED', ?, ?)
            ON CONFLICT(watch_id, batch_no_norm) DO UPDATE SET
                batch_no_raw = excluded.batch_no_raw,
                label = CASE WHEN excluded.label != '' THEN excluded.label ELSE watch_subs.label END,
                updated_at = excluded.updated_at
            """,
            (watch_id, raw, norm, label, now, now),
        )
        row = conn.execute(
            "SELECT * FROM watch_subs WHERE watch_id = ? AND batch_no_norm = ?",
            (watch_id, norm),
        ).fetchone()
        if row:
            saved.append(dict(row))
    conn.commit()
    return saved


def save_push_subscription(
    conn: sqlite3.Connection,
    watch_id: str,
    batches: list[dict[str, Any]],
    endpoint: str,
    p256dh: str,
    auth: str,
) -> int:
    """Attach anonymous VAPID Web Push keys to watched rows for watch_id."""
    now = utc_now_iso()
    if batches:
        upsert_watch_items(conn, watch_id, batches)
    else:
        # Ensure at least a sentinel subscription row exists if user enables push before saving strips
        existing = conn.execute(
            "SELECT COUNT(*) FROM watch_subs WHERE watch_id = ?",
            (watch_id,),
        ).fetchone()[0]
        if existing == 0:
            conn.execute(
                """
                INSERT INTO watch_subs (watch_id, batch_no_raw, batch_no_norm, label, push_endpoint, push_p256dh, push_auth, last_status, created_at, updated_at)
                VALUES (?, '__DEVICE__', '__DEVICE__', 'Device Push Registration', ?, ?, ?, 'NOT_REPORTED', ?, ?)
                """,
                (watch_id, endpoint, p256dh, auth, now, now),
            )

    cur = conn.execute(
        """
        UPDATE watch_subs
        SET push_endpoint = ?, push_p256dh = ?, push_auth = ?, updated_at = ?
        WHERE watch_id = ?
        """,
        (endpoint, p256dh, auth, now, watch_id),
    )
    conn.execute(
        """
        INSERT INTO push_events (watch_id, batch_no_norm, event_type, payload_json, status, created_at)
        VALUES (?, ?, 'SUBSCRIBE', ?, 'RECORDED', ?)
        """,
        (
            watch_id,
            batches[0]["batch_no"] if batches and "batch_no" in batches[0] else "WATCHLIST",
            json.dumps({"endpoint_prefix": endpoint[:48], "batch_count": len(batches)}),
            now,
        ),
    )
    conn.commit()
    return cur.rowcount


def get_stats_summary(conn: sqlite3.Connection) -> dict[str, Any]:
    """Return dashboard counts, filter facets, snapshot history, state delay stats, and push events."""
    total_alerts = conn.execute("SELECT COUNT(*) FROM nsq_alerts").fetchone()[0]
    live_alerts = conn.execute("SELECT COUNT(*) FROM nsq_alerts WHERE is_demo = 0").fetchone()[0]
    demo_alerts = conn.execute("SELECT COUNT(*) FROM nsq_alerts WHERE is_demo = 1").fetchone()[0]

    cat_rows = conn.execute(
        "SELECT category, COUNT(*) AS cnt FROM nsq_alerts GROUP BY category"
    ).fetchall()
    category_counts = {r["category"]: r["cnt"] for r in cat_rows}

    lab_rows = conn.execute(
        "SELECT lab_type, COUNT(*) AS cnt FROM nsq_alerts GROUP BY lab_type"
    ).fetchall()
    lab_counts = {r["lab_type"]: r["cnt"] for r in lab_rows}

    states = [
        r["state_ut"]
        for r in conn.execute("SELECT DISTINCT state_ut FROM nsq_alerts ORDER BY state_ut ASC").fetchall()
    ]
    months = [
        r["reported_month"]
        for r in conn.execute("SELECT DISTINCT reported_month FROM nsq_alerts ORDER BY reported_month DESC").fetchall()
    ]

    snapshots = [
        dict(r)
        for r in conn.execute("SELECT * FROM snapshots ORDER BY version DESC").fetchall()
    ]
    recent_diffs = [
        dict(r)
        for r in conn.execute("SELECT * FROM diff_log ORDER BY id DESC LIMIT 20").fetchall()
    ]
    state_delays = []
    for r in conn.execute(
        "SELECT * FROM state_delay_stats ORDER BY avg_delay_days DESC, state_ut ASC"
    ).fetchall():
        d = dict(r)
        d["metric_tag"] = "Illustrative Demo Metric"
        state_delays.append(d)

    recent_push_events = [
        dict(r)
        for r in conn.execute("SELECT * FROM push_events ORDER BY id DESC LIMIT 20").fetchall()
    ]

    latest_snapshot = snapshots[0] if snapshots else None

    return {
        "total_alerts": total_alerts,
        "live_reference_alerts": live_alerts,
        "demo_alerts": demo_alerts,
        "category_counts": category_counts,
        "lab_type_counts": lab_counts,
        "facets": {
            "states": states,
            "months": months,
            "categories": ["NSQ", "MISBRANDED", "SPURIOUS"],
            "lab_types": ["CENTRAL", "STATE"],
        },
        "latest_snapshot": latest_snapshot,
        "snapshots": snapshots,
        "recent_diffs": recent_diffs,
        "state_delay_stats": state_delays,
        "state_delay_metric_note": "Illustrative Demo Metric — benchmarked reporting lag model for CDSCO vs State Labs.",
        "recent_push_events": recent_push_events,
    }
