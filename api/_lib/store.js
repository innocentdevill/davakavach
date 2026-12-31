/**
 * Dual-Mode Storage Adapter for Vercel Serverless Functions:
 * - Zero-DB Default Mode: bundled JSON files + warm in-memory state + client localStorage sync.
 * - Persistent Cloud Mode: Turso (@libsql/client) when TURSO_DATABASE_URL & TURSO_AUTH_TOKEN are set.
 */

import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import webpush from "web-push";
import { matchBatch, normalizeBatch } from "../../public/lib/matcher.js";
import { explainAlert } from "../../public/lib/translator.js";

const SEED_URL = new URL("../../data/seed_cdsco_alerts.json", import.meta.url);
const LATE_URL = new URL("../../data/late_state_batch.json", import.meta.url);
const DELAY_URL = new URL("../../data/state_delay_stats.json", import.meta.url);

function loadJson(url) {
  return JSON.parse(fs.readFileSync(url, "utf8"));
}

const SEED_DATA = loadJson(SEED_URL).map((r, i) => ({
  ...r,
  id: r.id ?? i + 1,
  batch_no_norm: r.batch_no_norm || normalizeBatch(r.batch_no_raw),
  snapshot_version: 1,
  is_demo: Boolean(r.is_demo),
}));

const LATE_DATA = loadJson(LATE_URL).map((r, i) => ({
  ...r,
  id: SEED_DATA.length + i + 1,
  batch_no_norm: r.batch_no_norm || normalizeBatch(r.batch_no_raw),
  snapshot_version: 2,
  is_demo: Boolean(r.is_demo),
}));

const DELAY_BENCHMARKS = loadJson(DELAY_URL);

// Warm-instance in-memory store for Zero-DB default mode
const memState = {
  simActive: false,
  snapshots: [
    {
      version: 1,
      label: "Baseline CDSCO & State Lab Snapshot (v1)",
      source_type: "SEED",
      record_count: SEED_DATA.length,
      new_count: SEED_DATA.length,
      created_at: "2026-10-31T00:00:00Z",
    },
  ],
  diffLog: [],
  watchSubs: new Map(), // key: `${watch_id}::${batch_no_norm}`
  pushEvents: [],
  vapidKeys: null,
};

let tursoClient = null;
let tursoReadyPromise = null;

export function isTursoEnabled() {
  return Boolean(process.env.TURSO_DATABASE_URL && process.env.TURSO_AUTH_TOKEN);
}

export function getVapidConfig() {
  const pub = (process.env.VAPID_PUBLIC_KEY || "").trim();
  const priv = (process.env.VAPID_PRIVATE_KEY || "").trim();
  const subject = (process.env.VAPID_SUBJECT || "mailto:alerts@dawakavach.local").trim();

  if (pub && priv) {
    return { public_key: pub, private_key: priv, subject, source: "env" };
  }
  if (!memState.vapidKeys) {
    const generated = webpush.generateVAPIDKeys();
    memState.vapidKeys = {
      public_key: generated.publicKey,
      private_key: generated.privateKey,
      subject,
      source: "ephemeral_runtime",
    };
  }
  return memState.vapidKeys;
}

async function getTursoDb() {
  if (!isTursoEnabled()) return null;
  if (!tursoClient) {
    tursoClient = createClient({
      url: process.env.TURSO_DATABASE_URL,
      authToken: process.env.TURSO_AUTH_TOKEN,
    });
  }
  if (!tursoReadyPromise) {
    tursoReadyPromise = initTursoSchema(tursoClient);
  }
  await tursoReadyPromise;
  return tursoClient;
}

async function initTursoSchema(db) {
  const stmts = [
    `CREATE TABLE IF NOT EXISTS nsq_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_no_raw TEXT NOT NULL,
      batch_no_norm TEXT NOT NULL,
      molecule TEXT NOT NULL,
      brand_name TEXT NOT NULL,
      manufacturer TEXT NOT NULL,
      mfg_exp TEXT NOT NULL,
      category TEXT NOT NULL,
      lab_source TEXT NOT NULL,
      lab_type TEXT NOT NULL,
      state_ut TEXT NOT NULL,
      failed_tests TEXT NOT NULL,
      reported_month TEXT NOT NULL,
      source_url TEXT NOT NULL,
      remarks TEXT NOT NULL DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      snapshot_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version INTEGER UNIQUE NOT NULL,
      label TEXT NOT NULL,
      source_type TEXT NOT NULL,
      record_count INTEGER NOT NULL,
      new_count INTEGER NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS diff_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_version INTEGER NOT NULL,
      alert_id INTEGER NOT NULL,
      batch_no_norm TEXT NOT NULL,
      change_type TEXT NOT NULL,
      detected_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS watch_subs (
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
    )`,
    `CREATE TABLE IF NOT EXISTS push_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      watch_id TEXT NOT NULL,
      batch_no_norm TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS state_delay_stats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      state_ut TEXT UNIQUE NOT NULL,
      avg_delay_days REAL NOT NULL,
      median_delay_days REAL NOT NULL,
      alert_count INTEGER NOT NULL,
      last_reported_month TEXT NOT NULL,
      risk_tier TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  ];
  for (const sql of stmts) {
    await db.execute(sql);
  }

  const cntRes = await db.execute("SELECT COUNT(*) AS c FROM nsq_alerts");
  const count = Number(cntRes.rows[0]?.c || 0);
  if (count === 0) {
    const now = new Date().toISOString();
    for (const r of SEED_DATA) {
      await db.execute({
        sql: `INSERT INTO nsq_alerts (
          batch_no_raw, batch_no_norm, molecule, brand_name, manufacturer, mfg_exp,
          category, lab_source, lab_type, state_ut, failed_tests, reported_month,
          source_url, remarks, is_demo, snapshot_version, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        args: [
          r.batch_no_raw, r.batch_no_norm, r.molecule, r.brand_name, r.manufacturer, r.mfg_exp,
          r.category, r.lab_source, r.lab_type, r.state_ut, r.failed_tests, r.reported_month,
          r.source_url, r.remarks || "", r.is_demo ? 1 : 0, now,
        ],
      });
    }
    await db.execute({
      sql: `INSERT OR REPLACE INTO snapshots (version, label, source_type, record_count, new_count, notes, created_at)
            VALUES (1, 'Baseline CDSCO & State Lab Snapshot (v1)', 'SEED', ?, ?, 'Turso seed v1', ?)`,
      args: [SEED_DATA.length, SEED_DATA.length, now],
    });
    for (const d of DELAY_BENCHMARKS) {
      await db.execute({
        sql: `INSERT OR REPLACE INTO state_delay_stats (state_ut, avg_delay_days, median_delay_days, alert_count, last_reported_month, risk_tier, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        args: [d.state_ut, d.avg_delay_days, d.median_delay_days, d.alert_count, d.last_reported_month, d.risk_tier, now],
      });
    }
  }
}

function normalizeRow(r) {
  return {
    ...r,
    is_demo: Boolean(r.is_demo),
    batch_no_norm: r.batch_no_norm || normalizeBatch(r.batch_no_raw),
  };
}

export async function getAllAlerts({ includeDemo = true, simActive = false } = {}) {
  const db = await getTursoDb();
  if (db) {
    const sql = includeDemo
      ? "SELECT * FROM nsq_alerts ORDER BY snapshot_version DESC, id ASC"
      : "SELECT * FROM nsq_alerts WHERE is_demo = 0 ORDER BY snapshot_version DESC, id ASC";
    const res = await db.execute(sql);
    return res.rows.map(normalizeRow);
  }

  const useSim = Boolean(simActive || memState.simActive);
  const combined = useSim ? [...LATE_DATA, ...SEED_DATA] : [...SEED_DATA];
  return includeDemo ? combined : combined.filter((r) => !r.is_demo);
}

export async function getStats({ simActive = false } = {}) {
  const alerts = await getAllAlerts({ includeDemo: true, simActive });
  const categoryCounts = {};
  const labTypeCounts = {};
  const statesSet = new Set();
  const monthsSet = new Set();

  for (const a of alerts) {
    categoryCounts[a.category] = (categoryCounts[a.category] || 0) + 1;
    labTypeCounts[a.lab_type] = (labTypeCounts[a.lab_type] || 0) + 1;
    statesSet.add(a.state_ut);
    monthsSet.add(a.reported_month);
  }

  const db = await getTursoDb();
  let snapshots = memState.snapshots;
  let recentDiffs = memState.diffLog;
  let recentPushEvents = memState.pushEvents;

  if (db) {
    snapshots = (await db.execute("SELECT * FROM snapshots ORDER BY version DESC")).rows;
    recentDiffs = (await db.execute("SELECT * FROM diff_log ORDER BY id DESC LIMIT 20")).rows;
    recentPushEvents = (await db.execute("SELECT * FROM push_events ORDER BY id DESC LIMIT 20")).rows;
  }

  const delayStats = DELAY_BENCHMARKS.map((d) => {
    if (d.state_ut === "Central Lab (Average)") {
      return { ...d, alert_count: labTypeCounts.CENTRAL || d.alert_count };
    }
    const matching = alerts.filter((a) => a.state_ut === d.state_ut);
    return {
      ...d,
      alert_count: matching.length || d.alert_count,
      last_reported_month: matching[0]?.reported_month || d.last_reported_month,
    };
  });

  return {
    storage_mode: isTursoEnabled() ? "TURSO_LIBSQL" : "ZERO_DB_LOCAL_FIRST",
    total_alerts: alerts.length,
    live_reference_alerts: alerts.filter((a) => !a.is_demo).length,
    demo_alerts: alerts.filter((a) => a.is_demo).length,
    category_counts: categoryCounts,
    lab_type_counts: labTypeCounts,
    facets: {
      states: [...statesSet].sort(),
      months: [...monthsSet].sort().reverse(),
      categories: ["NSQ", "MISBRANDED", "SPURIOUS"],
      lab_types: ["CENTRAL", "STATE"],
    },
    latest_snapshot: snapshots[0] || { version: 1, label: "Baseline (v1)" },
    snapshots,
    recent_diffs: recentDiffs,
    state_delay_stats: delayStats,
    state_delay_metric_note: "Illustrative Demo Metric — benchmarked reporting lag model for CDSCO vs State Labs.",
    recent_push_events: recentPushEvents,
  };
}

export async function queryAlerts({
  q = "",
  category = "",
  state = "",
  labType = "",
  month = "",
  includeDemo = true,
  simActive = false,
  limit = 100,
  offset = 0,
} = {}) {
  let rows = await getAllAlerts({ includeDemo, simActive });
  const qClean = String(q || "").trim().toLowerCase();

  if (qClean) {
    const tokens = qClean.split(/\s+/).filter(Boolean);
    rows = rows.filter((a) => {
      const hay = [
        a.batch_no_raw,
        a.batch_no_norm,
        a.molecule,
        a.brand_name,
        a.manufacturer,
        a.failed_tests,
        a.state_ut,
        a.remarks,
      ]
        .join(" ")
        .toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }

  if (category) {
    const c = category.trim().toUpperCase();
    rows = rows.filter((a) => a.category === c);
  }
  if (state) {
    const s = state.trim().toLowerCase();
    rows = rows.filter((a) => a.state_ut.toLowerCase() === s);
  }
  if (labType) {
    const l = labType.trim().toUpperCase();
    rows = rows.filter((a) => a.lab_type === l);
  }
  if (month) {
    const m = month.trim();
    rows = rows.filter((a) => a.reported_month === m);
  }

  const total = rows.length;
  const sliced = rows.slice(offset, offset + limit).map((a) => ({
    ...a,
    explanation: explainAlert(a),
  }));

  return { total, limit, offset, items: sliced };
}

export async function upsertAndCheckWatch(watchId, batches = [], { includeDemo = true, simActive = false } = {}) {
  const alerts = await getAllAlerts({ includeDemo, simActive });
  const now = new Date().toISOString();
  const db = await getTursoDb();
  const items = [];
  let recalledCount = 0;
  let nearMatchCount = 0;

  for (const b of batches) {
    const raw = String(b.batch_no || b.batch_no_raw || "").trim();
    const norm = normalizeBatch(raw);
    if (!norm) continue;

    const key = `${watchId}::${norm}`;
    const prevMem = memState.watchSubs.get(key);
    const prevStatus = prevMem?.last_status || "NOT_REPORTED";

    const matchRes = matchBatch(raw, alerts, { nearLimit: 3 });
    const best = matchRes.best_match;
    if (best) best.explanation = explainAlert(best.alert);

    let status = "NOT_REPORTED";
    let matchedId = null;
    if (matchRes.match_status === "EXACT" && best) {
      status = "RECALLED";
      recalledCount++;
      matchedId = best.alert.id;
    } else if (matchRes.match_status === "NEAR_MATCH" && best) {
      status = "NEAR_MATCH";
      nearMatchCount++;
      matchedId = best.alert.id;
    }

    if (db) {
      await db.execute({
        sql: `INSERT INTO watch_subs (watch_id, batch_no_raw, batch_no_norm, label, last_status, last_matched_alert_id, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(watch_id, batch_no_norm) DO UPDATE SET
                batch_no_raw = excluded.batch_no_raw,
                label = CASE WHEN excluded.label != '' THEN excluded.label ELSE watch_subs.label END,
                last_status = excluded.last_status,
                last_matched_alert_id = excluded.last_matched_alert_id,
                updated_at = excluded.updated_at`,
        args: [watchId, raw, norm, b.label || "", status, matchedId, now, now],
      });
    } else {
      memState.watchSubs.set(key, {
        ...(prevMem || {}),
        watch_id: watchId,
        batch_no_raw: raw,
        batch_no_norm: norm,
        label: b.label || prevMem?.label || "",
        last_status: status,
        last_matched_alert_id: matchedId,
        updated_at: now,
      });
    }

    items.push({
      batch_no_raw: raw,
      batch_no_norm: norm,
      label: b.label || prevMem?.label || "",
      status,
      previous_status: prevStatus,
      newly_flipped: prevStatus === "NOT_REPORTED" && status !== "NOT_REPORTED",
      best_match: best,
      match_status: matchRes.match_status,
    });
  }

  return {
    watch_id: watchId,
    snapshot_version: simActive || memState.simActive ? 2 : 1,
    checked_count: items.length,
    recalled_count: recalledCount,
    near_match_count: nearMatchCount,
    items,
  };
}

export async function savePushSub(watchId, subscription, batches = []) {
  const now = new Date().toISOString();
  const endpoint = subscription?.endpoint || "";
  const p256dh = subscription?.keys?.p256dh || "";
  const auth = subscription?.keys?.auth || "";
  const db = await getTursoDb();

  if (db) {
    if (batches.length) {
      await upsertAndCheckWatch(watchId, batches);
    }
    await db.execute({
      sql: `UPDATE watch_subs SET push_endpoint = ?, push_p256dh = ?, push_auth = ?, updated_at = ? WHERE watch_id = ?`,
      args: [endpoint, p256dh, auth, now, watchId],
    });
    await db.execute({
      sql: `INSERT INTO push_events (watch_id, batch_no_norm, event_type, payload_json, status, created_at)
            VALUES (?, 'WATCHLIST', 'SUBSCRIBE', ?, 'RECORDED', ?)`,
      args: [watchId, JSON.stringify({ endpoint_prefix: endpoint.slice(0, 48) }), now],
    });
    return { status: "subscribed", watch_id: watchId, storage: "TURSO_LIBSQL" };
  }

  for (const b of batches) {
    const norm = normalizeBatch(b.batch_no || b.batch_no_raw);
    if (!norm) continue;
    const key = `${watchId}::${norm}`;
    const existing = memState.watchSubs.get(key) || { watch_id: watchId, batch_no_raw: b.batch_no, batch_no_norm: norm };
    memState.watchSubs.set(key, {
      ...existing,
      push_endpoint: endpoint,
      push_p256dh: p256dh,
      push_auth: auth,
      updated_at: now,
    });
  }
  memState.pushEvents.unshift({
    watch_id: watchId,
    batch_no_norm: "WATCHLIST",
    event_type: "SUBSCRIBE",
    status: "RECORDED",
    created_at: now,
  });
  return { status: "subscribed", watch_id: watchId, storage: "ZERO_DB_LOCAL_FIRST" };
}

export async function applyLateStateSimulation(batches = []) {
  const now = new Date().toISOString();
  const db = await getTursoDb();

  if (db) {
    const existingSim = await db.execute("SELECT version FROM snapshots WHERE source_type = 'SIMULATED_LATE_STATE' LIMIT 1");
    if (existingSim.rows.length === 0) {
      for (const r of LATE_DATA) {
        const ins = await db.execute({
          sql: `INSERT INTO nsq_alerts (
            batch_no_raw, batch_no_norm, molecule, brand_name, manufacturer, mfg_exp,
            category, lab_source, lab_type, state_ut, failed_tests, reported_month,
            source_url, remarks, is_demo, snapshot_version, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 2, ?)`,
          args: [
            r.batch_no_raw, r.batch_no_norm, r.molecule, r.brand_name, r.manufacturer, r.mfg_exp,
            r.category, r.lab_source, r.lab_type, r.state_ut, r.failed_tests, r.reported_month,
            r.source_url, r.remarks || "", now,
          ],
        });
        await db.execute({
          sql: `INSERT INTO diff_log (snapshot_version, alert_id, batch_no_norm, change_type, detected_at) VALUES (2, ?, ?, 'ADDED', ?)`,
          args: [Number(ins.lastInsertRowid || 0), r.batch_no_norm, now],
        });
      }
      await db.execute({
        sql: `INSERT OR REPLACE INTO snapshots (version, label, source_type, record_count, new_count, notes, created_at)
              VALUES (2, 'Month+1 State Lab Addendum (v2)', ?, ?, 'Simulated late State Lab upload', ?)`,
        args: [SEED_DATA.length + LATE_DATA.length, LATE_DATA.length, now],
      });
    }
  } else {
    memState.simActive = true;
    if (!memState.snapshots.some((s) => s.version === 2)) {
      memState.snapshots.unshift({
        version: 2,
        label: "Month+1 State Lab Addendum (v2)",
        source_type: "SIMULATED_LATE_STATE",
        record_count: SEED_DATA.length + LATE_DATA.length,
        new_count: LATE_DATA.length,
        created_at: now,
      });
      memState.diffLog = LATE_DATA.map((r, i) => ({
        id: i + 1,
        snapshot_version: 2,
        alert_id: r.id,
        batch_no_norm: r.batch_no_norm,
        change_type: "ADDED",
        detected_at: now,
      }));
    }
  }

  const activeAlerts = await getAllAlerts({ includeDemo: true, simActive: true });
  const targetBatches = batches.length
    ? batches
    : [...memState.watchSubs.values()].map((s) => ({ batch_no: s.batch_no_raw, label: s.label }));

  const flaggedItems = [];
  const pushEvents = [];
  const vapid = getVapidConfig();

  for (const b of targetBatches) {
    const raw = b.batch_no || b.batch_no_raw;
    const norm = normalizeBatch(raw);
    const matchRes = matchBatch(raw, activeAlerts, { nearLimit: 3 });
    if (matchRes.match_status !== "NO_MATCH" && matchRes.best_match) {
      const alert = matchRes.best_match.alert;
      const exp = explainAlert(alert);
      flaggedItems.push({
        batch_no_raw: raw,
        batch_no_norm: norm,
        status: matchRes.match_status === "EXACT" ? "RECALLED" : "NEAR_MATCH",
        newly_flipped: true,
        alert,
        explanation: exp,
        char_diff: matchRes.best_match.char_diff,
      });

      let evStatus = "DRY_RUN";
      if (b.subscription?.endpoint && vapid.source === "env") {
        try {
          webpush.setVapidDetails(vapid.subject, vapid.public_key, vapid.private_key);
          await webpush.sendNotification(
            b.subscription,
            JSON.stringify({
              title: `DawaKavach Recall Alert: ${alert.batch_no_raw}`,
              body: `${alert.brand_name} flagged ${alert.category} (${alert.lab_source})`,
              url: "/#medicine-box",
            })
          );
          evStatus = "DELIVERED";
        } catch (_e) {
          evStatus = "FAILED";
        }
      }
      const ev = {
        watch_id: b.watch_id || "anonymous",
        batch_no_norm: norm,
        event_type: evStatus === "DELIVERED" ? "DELIVERED" : "DRY_RUN",
        status: evStatus,
        created_at: now,
      };
      memState.pushEvents.unshift(ev);
      pushEvents.push(ev);
    }
  }

  return {
    snapshot_version: 2,
    added_count: LATE_DATA.length,
    sweep: {
      swept_count: targetBatches.length,
      flagged_count: flaggedItems.length,
      newly_flipped_count: flaggedItems.length,
      flagged_items: flaggedItems,
      push_events: pushEvents,
    },
  };
}

export async function resetSimulation() {
  const db = await getTursoDb();
  if (db) {
    await db.execute("DELETE FROM nsq_alerts WHERE snapshot_version > 1");
    await db.execute("DELETE FROM diff_log WHERE snapshot_version > 1");
    await db.execute("DELETE FROM snapshots WHERE version > 1");
    await db.execute("UPDATE watch_subs SET last_status = 'NOT_REPORTED', last_matched_alert_id = NULL");
  }
  memState.simActive = false;
  memState.snapshots = memState.snapshots.filter((s) => s.version === 1);
  memState.diffLog = [];
  for (const [k, v] of memState.watchSubs.entries()) {
    memState.watchSubs.set(k, { ...v, last_status: "NOT_REPORTED", last_matched_alert_id: null });
  }
  return { reset: true, restored_snapshot_version: 1 };
}
