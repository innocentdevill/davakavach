import { handleCorsPreflight, readJsonBody, sendJson } from "./_lib/http.js";
import { upsertAndCheckWatch } from "./_lib/store.js";
import { STATUTORY_DISCLAIMER_EN, STATUTORY_DISCLAIMER_HI } from "../public/lib/translator.js";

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
  if (!watchId) {
    return sendJson(res, 400, { error: "Missing watch_id." });
  }
  const batches = Array.isArray(body.batches) ? body.batches : [];
  const resData = await upsertAndCheckWatch(watchId, batches, {
    includeDemo: body.include_demo !== false,
    simActive: Boolean(body.sim_active),
  });

  sendJson(res, 200, {
    ...resData,
    disclaimer_en: STATUTORY_DISCLAIMER_EN,
    disclaimer_hi: STATUTORY_DISCLAIMER_HI,
  });
}
