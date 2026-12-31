import { handleCorsPreflight, readJsonBody, sendJson } from "../_lib/http.js";
import { applyLateStateSimulation } from "../_lib/store.js";

export default async function handler(req, res) {
  if (handleCorsPreflight(req, res)) return;
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Method not allowed. Use POST." });
  }
  let body = {};
  try {
    body = await readJsonBody(req);
  } catch (_e) {
    body = {};
  }
  const batches = Array.isArray(body.batches) ? body.batches : [];
  const result = await applyLateStateSimulation(batches);
  sendJson(res, 200, result);
}
