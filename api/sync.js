import { handleCorsPreflight, sendJson } from "./_lib/http.js";
import { runCdscoSync } from "../scripts/sync_cdsco.mjs";

export default async function handler(req, res) {
  if (handleCorsPreflight(req, res)) return;
  // Read-only / dry-run safe in serverless stateless filesystem; persistent sync runs via GitHub Actions
  const result = await runCdscoSync({ write: false, timeoutMs: 6000 });
  sendJson(res, 200, {
    ...result,
    note: "Persistent seed updates run on schedule via .github/workflows/sync-cdsco.yml.",
  });
}
