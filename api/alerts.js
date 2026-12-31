import { getQuery, handleCorsPreflight, sendJson } from "./_lib/http.js";
import { queryAlerts } from "./_lib/store.js";

export default async function handler(req, res) {
  if (handleCorsPreflight(req, res)) return;
  const q = getQuery(req);
  const result = await queryAlerts({
    q: q.q || "",
    category: q.category || "",
    state: q.state || "",
    labType: q.lab_type || "",
    month: q.month || "",
    includeDemo: q.include_demo !== "false",
    simActive: q.sim === "1" || q.sim === "true",
    limit: Math.min(200, Math.max(1, Number.parseInt(q.limit || "100", 10) || 100)),
    offset: Math.max(0, Number.parseInt(q.offset || "0", 10) || 0),
  });
  sendJson(res, 200, result);
}
