/**
 * Dual-mode local-first storage adapter (localStorage in browser, in-memory fallback in Node).
 */

import { matchBatch, normalizeBatch } from "./matcher.js";
import { explainAlert } from "./translator.js";

const KEYS = {
  WATCH_ID: "dk_watch_id",
  BOX: "dk_medicine_box",
  LANG: "dk_lang",
  SIM_ACTIVE: "dk_sim_late_state",
  DIFF_LOG: "dk_diff_log",
  PUSH_EVENTS: "dk_push_events",
};

const memStore = new Map();

function storeGet(key) {
  try {
    if (typeof localStorage !== "undefined") return localStorage.getItem(key);
  } catch (_e) {
    // ignore
  }
  return memStore.get(key) ?? null;
}

function storeSet(key, val) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, val);
      return;
    }
  } catch (_e) {
    // ignore
  }
  memStore.set(key, val);
}

function readJson(key, fallback) {
  try {
    const raw = storeGet(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_e) {
    return fallback;
  }
}

function writeJson(key, obj) {
  storeSet(key, JSON.stringify(obj));
}

export function getWatchId() {
  let id = storeGet(KEYS.WATCH_ID);
  if (!id) {
    id =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `dk-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
    storeSet(KEYS.WATCH_ID, id);
  }
  return id;
}

export function getLang() {
  return storeGet(KEYS.LANG) || "BI";
}

export function setLang(lang) {
  storeSet(KEYS.LANG, lang);
}

export function getMedicineBox() {
  const arr = readJson(KEYS.BOX, []);
  return Array.isArray(arr) ? arr : [];
}

export function saveMedicineBox(items) {
  writeJson(KEYS.BOX, items);
  return items;
}

export function isSimulationActive() {
  return storeGet(KEYS.SIM_ACTIVE) === "true";
}

export function getLocalDiffLog() {
  return readJson(KEYS.DIFF_LOG, []);
}

export function getLocalPushEvents() {
  return readJson(KEYS.PUSH_EVENTS, []);
}

export function getActiveAlertsLocal(seedAlerts, lateAlerts) {
  if (!isSimulationActive()) return [...seedAlerts];
  const seen = new Set(seedAlerts.map((a) => a.batch_no_norm || normalizeBatch(a.batch_no_raw)));
  const extras = lateAlerts
    .filter((a) => !seen.has(a.batch_no_norm || normalizeBatch(a.batch_no_raw)))
    .map((a, idx) => ({
      ...a,
      id: seedAlerts.length + idx + 1,
      batch_no_norm: a.batch_no_norm || normalizeBatch(a.batch_no_raw),
      snapshot_version: 2,
    }));
  return [...extras, ...seedAlerts];
}

export function checkWatchLocal(batches, activeAlerts) {
  const box = getMedicineBox();
  const prevByNorm = new Map(box.map((b) => [b.batch_no_norm, b]));
  const items = [];

  for (const b of batches) {
    const raw = String(b.batch_no || b.batch_no_raw || "").trim();
    const norm = normalizeBatch(raw);
    if (!norm) continue;

    const prev = prevByNorm.get(norm);
    const prevStatus = prev?.status || "NOT_REPORTED";
    const matchRes = matchBatch(raw, activeAlerts, { nearLimit: 3 });
    const best = matchRes.best_match;
    if (best) best.explanation = explainAlert(best.alert);

    const status =
      matchRes.match_status === "EXACT"
        ? "RECALLED"
        : matchRes.match_status === "NEAR_MATCH"
          ? "NEAR_MATCH"
          : "NOT_REPORTED";

    items.push({
      batch_no_raw: raw,
      batch_no_norm: norm,
      label: b.label || prev?.label || "",
      status,
      previous_status: prevStatus,
      newly_flipped: prevStatus === "NOT_REPORTED" && status !== "NOT_REPORTED",
      best_match: best,
      match_status: matchRes.match_status,
    });
  }

  return {
    watch_id: getWatchId(),
    snapshot_version: isSimulationActive() ? 2 : 1,
    items,
  };
}

export function simulateLateStateLocal(seedAlerts, lateAlerts) {
  storeSet(KEYS.SIM_ACTIVE, "true");
  const now = new Date().toISOString();
  const activeAlerts = getActiveAlertsLocal(seedAlerts, lateAlerts);

  const diffs = lateAlerts.map((a, idx) => ({
    id: idx + 1,
    snapshot_version: 2,
    batch_no_norm: a.batch_no_norm || normalizeBatch(a.batch_no_raw),
    change_type: "ADDED",
    detected_at: now,
  }));
  writeJson(KEYS.DIFF_LOG, diffs);

  const box = getMedicineBox();
  const check = checkWatchLocal(box, activeAlerts);
  const flaggedItems = check.items.filter((it) => it.status !== "NOT_REPORTED");

  const watchId = getWatchId();
  const pushEvents = getLocalPushEvents();
  for (const it of flaggedItems) {
    pushEvents.unshift({
      watch_id: watchId,
      batch_no_norm: it.batch_no_norm,
      event_type: "MATCH_DETECTED",
      status: "LOCAL_SWEEP_TRIGGERED",
      created_at: now,
    });
  }
  writeJson(KEYS.PUSH_EVENTS, pushEvents.slice(0, 30));

  return {
    snapshot_version: 2,
    added_count: lateAlerts.length,
    sweep: {
      swept_count: box.length,
      flagged_count: flaggedItems.length,
      newly_flipped_count: flaggedItems.filter((it) => it.newly_flipped).length,
      flagged_items: flaggedItems,
      push_events: pushEvents.slice(0, flaggedItems.length),
    },
  };
}

export function resetSimulationLocal(seedAlerts) {
  storeSet(KEYS.SIM_ACTIVE, "false");
  writeJson(KEYS.DIFF_LOG, []);
  const box = getMedicineBox();
  const checked = checkWatchLocal(box, seedAlerts);
  const updated = box.map((b) => {
    const hit = checked.items.find((it) => it.batch_no_norm === b.batch_no_norm);
    return hit ? { ...b, status: hit.status, newly_flipped: false, best_match: hit.best_match } : b;
  });
  saveMedicineBox(updated);
  return { reset: true, restored_snapshot_version: 1 };
}
