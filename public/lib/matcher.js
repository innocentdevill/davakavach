/**
 * Batch normalization & weighted Damerau-Levenshtein matcher for embossed foil OCR.
 * Shared identically by browser (ESM) and Vercel Node.js API functions.
 */

const BATCH_PREFIX_RE = /^(?:BATCH\s*(?:NO\.?|NUM(?:BER)?)?|B\.?\s*NO\.?|BNO|LOT\s*(?:NO\.?)?)[:.\-\s#]+/i;
const SHORT_B_PREFIX_RE = /^B[:.\s#]+/i;
const NON_ALNUM_RE = /[^A-Z0-9]+/g;

const RAW_CONFUSION_PAIRS = [
  ["O", "0", 0.15],
  ["B", "8", 0.20],
  ["I", "1", 0.18],
  ["L", "1", 0.22],
  ["I", "L", 0.22],
  ["S", "5", 0.22],
  ["Z", "2", 0.25],
  ["G", "6", 0.28],
  ["D", "0", 0.28],
  ["Q", "0", 0.25],
  ["D", "O", 0.28],
  ["Q", "O", 0.25],
  ["U", "V", 0.28],
  ["M", "N", 0.30],
  ["C", "G", 0.32],
];

export const CONFUSION_MATRIX = new Map();
for (const [a, b, cost] of RAW_CONFUSION_PAIRS) {
  CONFUSION_MATRIX.set(`${a}:${b}`, cost);
  CONFUSION_MATRIX.set(`${b}:${a}`, cost);
}

export function normalizeBatch(raw) {
  if (!raw) return "";
  let s = String(raw).trim();
  for (let i = 0; i < 2; i++) {
    let next = s.replace(BATCH_PREFIX_RE, "").trim();
    if (next === s) {
      next = s.replace(SHORT_B_PREFIX_RE, "").trim();
    }
    s = next;
  }
  return s.toUpperCase().replace(NON_ALNUM_RE, "");
}

export function substitutionCost(c1, c2) {
  if (c1 === c2) return 0;
  return CONFUSION_MATRIX.get(`${c1}:${c2}`) ?? 1.0;
}

export function weightedDamerauLevenshtein(source, target) {
  const m = source.length;
  const n = target.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  const back = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(null));

  for (let i = 1; i <= m; i++) {
    dp[i][0] = i;
    back[i][0] = ["delete", i - 1, 0, 1.0];
  }
  for (let j = 1; j <= n; j++) {
    dp[0][j] = j;
    back[0][j] = ["insert", 0, j - 1, 1.0];
  }

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const subC = substitutionCost(source[i - 1], target[j - 1]);
      const costSub = dp[i - 1][j - 1] + subC;
      const costDel = dp[i - 1][j] + 1.0;
      const costIns = dp[i][j - 1] + 1.0;

      let best = costSub;
      let opName = subC === 0 ? "equal" : subC < 1.0 ? "confused" : "substitute";
      let step = [opName, i - 1, j - 1, subC];

      if (costDel < best) {
        best = costDel;
        step = ["delete", i - 1, j, 1.0];
      }
      if (costIns < best) {
        best = costIns;
        step = ["insert", i, j - 1, 1.0];
      }

      if (
        i > 1 &&
        j > 1 &&
        source[i - 1] === target[j - 2] &&
        source[i - 2] === target[j - 1] &&
        source[i - 1] !== source[i - 2]
      ) {
        const costTrans = dp[i - 2][j - 2] + 1.0;
        if (costTrans < best) {
          best = costTrans;
          step = ["transpose", i - 2, j - 2, 1.0];
        }
      }

      dp[i][j] = best;
      back[i][j] = step;
    }
  }

  const charDiff = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    const step = back[i][j];
    if (!step) break;
    const [op, pi, pj, cost] = step;
    if (op === "equal" || op === "confused" || op === "substitute") {
      charDiff.push({
        op,
        input_char: source[pi],
        target_char: target[pj],
        cost: Number(cost.toFixed(3)),
      });
    } else if (op === "delete") {
      charDiff.push({ op: "delete", input_char: source[pi], target_char: "", cost: 1.0 });
    } else if (op === "insert") {
      charDiff.push({ op: "insert", input_char: "", target_char: target[pj], cost: 1.0 });
    } else if (op === "transpose") {
      charDiff.push({
        op: "transpose",
        input_char: source.slice(pi, pi + 2),
        target_char: target.slice(pj, pj + 2),
        cost: 1.0,
      });
    }
    i = pi;
    j = pj;
  }

  charDiff.reverse();
  return {
    distance: Number(dp[m][n].toFixed(4)),
    charDiff,
  };
}

export function matchBatch(
  queryRaw,
  alerts,
  { maxDistance = 1.6, minSimilarity = 0.72, nearLimit = 5 } = {}
) {
  const queryNorm = normalizeBatch(queryRaw);
  if (!queryNorm) {
    return {
      query_raw: queryRaw,
      query_norm: "",
      match_status: "NO_MATCH",
      exact_matches: [],
      near_matches: [],
      best_match: null,
    };
  }

  const exactMatches = [];
  const nearCandidates = [];

  for (const alert of alerts || []) {
    const targetNorm = alert.batch_no_norm || normalizeBatch(alert.batch_no_raw);
    if (!targetNorm) continue;

    if (queryNorm === targetNorm) {
      const charDiff = [...queryNorm].map((ch) => ({
        op: "equal",
        input_char: ch,
        target_char: ch,
        cost: 0,
      }));
      exactMatches.push({
        alert,
        match_type: "EXACT",
        distance: 0,
        similarity: 1,
        char_diff: charDiff,
      });
      continue;
    }

    if (queryNorm.length < 3 || targetNorm.length < 3) continue;
    if (Math.abs(queryNorm.length - targetNorm.length) > 2) continue;

    const { distance, charDiff } = weightedDamerauLevenshtein(queryNorm, targetNorm);
    const maxLen = Math.max(queryNorm.length, targetNorm.length, 1);
    const similarity = Number(Math.max(0, 1 - distance / maxLen).toFixed(4));

    if (distance <= maxDistance && similarity >= minSimilarity) {
      nearCandidates.push({
        alert,
        match_type: "NEAR_MATCH",
        distance,
        similarity,
        char_diff: charDiff,
      });
    }
  }

  nearCandidates.sort(
    (a, b) => a.distance - b.distance || b.similarity - a.similarity || (a.alert.id || 0) - (b.alert.id || 0)
  );
  const nearMatches = nearCandidates.slice(0, nearLimit);

  let matchStatus = "NO_MATCH";
  let bestMatch = null;
  if (exactMatches.length > 0) {
    matchStatus = "EXACT";
    bestMatch = exactMatches[0];
  } else if (nearMatches.length > 0) {
    matchStatus = "NEAR_MATCH";
    bestMatch = nearMatches[0];
  }

  return {
    query_raw: queryRaw,
    query_norm: queryNorm,
    match_status: matchStatus,
    exact_matches: exactMatches,
    near_matches: nearMatches,
    best_match: bestMatch,
  };
}
