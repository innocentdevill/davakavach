import { handleCorsPreflight, sendJson } from "../_lib/http.js";
import { getVapidConfig } from "../_lib/store.js";

export default async function handler(req, res) {
  if (handleCorsPreflight(req, res)) return;
  const vapid = getVapidConfig();
  sendJson(res, 200, {
    public_key: vapid.public_key,
    subject: vapid.subject,
    source: vapid.source,
  });
}
