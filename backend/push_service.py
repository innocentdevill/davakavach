"""Anonymous VAPID Web Push key management and delivery service."""

from __future__ import annotations

import base64
import json
import logging
import sqlite3
from typing import Any
from urllib.parse import urlparse

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from pywebpush import WebPushException, webpush

from backend.config import VAPID_KEYS_PATH, VAPID_PRIVATE_KEY, VAPID_PUBLIC_KEY, VAPID_SUBJECT
from backend.db import utc_now_iso

logger = logging.getLogger(__name__)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def ensure_vapid_keys() -> dict[str, str]:
    """Load VAPID keys from env vars or persist auto-generated EC P-256 keys in runtime/vapid_keys.json."""
    if VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY:
        return {
            "public_key": VAPID_PUBLIC_KEY,
            "private_key": VAPID_PRIVATE_KEY,
            "subject": VAPID_SUBJECT,
            "source": "env",
        }

    if VAPID_KEYS_PATH.is_file():
        try:
            data = json.loads(VAPID_KEYS_PATH.read_text(encoding="utf-8"))
            if data.get("public_key") and data.get("private_key_pem"):
                return {
                    "public_key": data["public_key"],
                    "private_key": data["private_key_pem"],
                    "subject": VAPID_SUBJECT,
                    "source": "runtime_file",
                }
        except Exception as exc:
            logger.warning("Corrupt vapid_keys.json; regenerating (%s)", exc)

    # Generate EC P-256 keypair
    private_key = ec.generate_private_key(ec.SECP256R1())
    pub_bytes = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )
    pub_b64 = _b64url_encode(pub_bytes)
    priv_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode("utf-8")
    priv_num = private_key.private_numbers().private_value.to_bytes(32, "big")
    priv_b64 = _b64url_encode(priv_num)

    VAPID_KEYS_PATH.parent.mkdir(parents=True, exist_ok=True)
    VAPID_KEYS_PATH.write_text(
        json.dumps(
            {
                "public_key": pub_b64,
                "private_key_b64": priv_b64,
                "private_key_pem": priv_pem,
                "created_at": utc_now_iso(),
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    return {
        "public_key": pub_b64,
        "private_key": priv_pem,
        "subject": VAPID_SUBJECT,
        "source": "generated",
    }


def dispatch_push_for_matches(
    conn: sqlite3.Connection,
    matched_watches: list[dict[str, Any]],
    snapshot_version: int,
) -> list[dict[str, Any]]:
    """Log MATCH_DETECTED and attempt real VAPID Web Push (with graceful DRY_RUN/FAILED fallback)."""
    vapid = ensure_vapid_keys()
    now = utc_now_iso()
    events_out: list[dict[str, Any]] = []

    for item in matched_watches:
        sub = item["watch_sub"]
        alert = item["alert"]
        watch_id = sub["watch_id"]
        batch_norm = sub["batch_no_norm"]

        payload = {
            "title": f"DawaKavach Recall Alert: {alert['batch_no_raw']}",
            "body": f"{alert['brand_name']} ({alert['molecule']}) flagged {alert['category']} by {alert['lab_source']}.",
            "batch_no_norm": batch_norm,
            "category": alert["category"],
            "snapshot_version": snapshot_version,
            "url": "/#medicine-box",
        }
        payload_json = json.dumps(payload)

        conn.execute(
            """
            INSERT INTO push_events (watch_id, batch_no_norm, event_type, payload_json, status, created_at)
            VALUES (?, ?, 'MATCH_DETECTED', ?, 'QUEUED', ?)
            """,
            (watch_id, batch_norm, payload_json, now),
        )

        endpoint = sub.get("push_endpoint")
        p256dh = sub.get("push_p256dh")
        auth = sub.get("push_auth")

        if not (endpoint and p256dh and auth):
            status_str = "NO_BROWSER_SUBSCRIPTION"
            conn.execute(
                """
                INSERT INTO push_events (watch_id, batch_no_norm, event_type, payload_json, status, created_at)
                VALUES (?, ?, 'DRY_RUN', ?, ?, ?)
                """,
                (watch_id, batch_norm, payload_json, status_str, now),
            )
            events_out.append({"watch_id": watch_id, "batch_no_norm": batch_norm, "event_type": "DRY_RUN", "status": status_str})
            continue

        parsed_ep = urlparse(endpoint)
        is_local_or_mock = parsed_ep.scheme != "https" or parsed_ep.hostname in {"localhost", "127.0.0.1", "example.com"}

        if is_local_or_mock:
            status_str = "LOCAL_OR_MOCK_ENDPOINT"
            conn.execute(
                """
                INSERT INTO push_events (watch_id, batch_no_norm, event_type, payload_json, status, created_at)
                VALUES (?, ?, 'DRY_RUN', ?, ?, ?)
                """,
                (watch_id, batch_norm, payload_json, status_str, now),
            )
            events_out.append({"watch_id": watch_id, "batch_no_norm": batch_norm, "event_type": "DRY_RUN", "status": status_str})
            continue

        try:
            webpush(
                subscription_info={
                    "endpoint": endpoint,
                    "keys": {"p256dh": p256dh, "auth": auth},
                },
                data=payload_json,
                vapid_private_key=vapid["private_key"],
                vapid_claims={"sub": vapid["subject"]},
                ttl=3600,
            )
            conn.execute(
                """
                INSERT INTO push_events (watch_id, batch_no_norm, event_type, payload_json, status, created_at)
                VALUES (?, ?, 'DELIVERED', ?, 'SENT_201', ?)
                """,
                (watch_id, batch_norm, payload_json, now),
            )
            events_out.append({"watch_id": watch_id, "batch_no_norm": batch_norm, "event_type": "DELIVERED", "status": "SENT_201"})
        except WebPushException as exc:
            err_msg = str(exc)[:180]
            conn.execute(
                """
                INSERT INTO push_events (watch_id, batch_no_norm, event_type, payload_json, status, created_at)
                VALUES (?, ?, 'FAILED', ?, ?, ?)
                """,
                (watch_id, batch_norm, payload_json, err_msg, now),
            )
            events_out.append({"watch_id": watch_id, "batch_no_norm": batch_norm, "event_type": "FAILED", "status": err_msg})
        except Exception as exc:
            err_msg = str(exc)[:180]
            conn.execute(
                """
                INSERT INTO push_events (watch_id, batch_no_norm, event_type, payload_json, status, created_at)
                VALUES (?, ?, 'FAILED', ?, ?, ?)
                """,
                (watch_id, batch_norm, payload_json, err_msg, now),
            )
            events_out.append({"watch_id": watch_id, "batch_no_norm": batch_norm, "event_type": "FAILED", "status": err_msg})

    conn.commit()
    return events_out
