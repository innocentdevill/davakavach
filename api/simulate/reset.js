import { handleCorsPreflight, sendJson } from "../_lib/http.js";
import { resetSimulation } from "../_lib/store.js";

export default async function handler(req, res) {
  if (handleCorsPreflight(req, res)) return;
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Method not allowed. Use POST." });
  }
  const result = await resetSimulation();
  sendJson(res, 200, result);
}
