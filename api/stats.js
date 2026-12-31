import { getQuery, handleCorsPreflight, sendJson } from "./_lib/http.js";
import { getStats } from "./_lib/store.js";
import { ACT_MAPPING, STATUTORY_DISCLAIMER_EN, STATUTORY_DISCLAIMER_HI } from "../public/lib/translator.js";

export default async function handler(req, res) {
  if (handleCorsPreflight(req, res)) return;
  const q = getQuery(req);
  const simActive = q.sim === "1" || q.sim === "true";
  const stats = await getStats({ simActive });
  sendJson(res, 200, {
    ...stats,
    act_mapping: ACT_MAPPING,
    statutory_disclaimer_en: STATUTORY_DISCLAIMER_EN,
    statutory_disclaimer_hi: STATUTORY_DISCLAIMER_HI,
  });
}
