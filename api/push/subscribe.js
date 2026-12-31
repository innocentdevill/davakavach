import { handleCorsPreflight, readJsonBody, sendJson } from "../_lib/http.js";
import { savePushSub } from "../_lib/store.js";

export default async function handler(req, res) {
  if (handleCorsPreflight(req, res)) return;
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Method not allowed. Use POST." });
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (_e) {
    return sendJson(res, 400, { error: "Invalid JSON body." });
  }
  const watchId = String(body.watch_id || "").trim();
  if (!watchId || !body.subscription?.endpoint) {
    return sendJson(res, 400, { error: "Missing watch_id or subscription.endpoint." });
  }
  const result = await savePushSub(
    watchId,
    body.subscription,
    Array.isArray(body.batches) ? body.batches : []
  );
  sendJson(res, 200, result);
}
