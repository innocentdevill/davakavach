"""Batch normalization and weighted Damerau-Levenshtein fuzzy matcher for embossed foil OCR."""

from __future__ import annotations

import re
from typing import Any

# Prefix patterns commonly printed before batch numbers on Indian blister foils & cartons
_BATCH_PREFIX_RE = re.compile(
    r"^(?:BATCH\s*(?:NO\.?|NUM(?:BER)?)?|B\.?\s*NO\.?|BNO|LOT\s*(?:NO\.?)?)[:.\-\s#]+",
    re.IGNORECASE,
)
_SHORT_B_PREFIX_RE = re.compile(r"^B[:.\s#]+", re.IGNORECASE)
_NON_ALNUM_RE = re.compile(r"[^A-Z0-9]+")

# Symmetric OCR / embossing glyph confusion cost matrix
_RAW_CONFUSION_PAIRS: dict[tuple[str, str], float] = {
    ("O", "0"): 0.15,
    ("B", "8"): 0.20,
    ("I", "1"): 0.18,
    ("L", "1"): 0.22,
    ("I", "L"): 0.22,
    ("S", "5"): 0.22,
    ("Z", "2"): 0.25,
    ("G", "6"): 0.28,
    ("D", "0"): 0.28,
    ("Q", "0"): 0.25,
    ("D", "O"): 0.28,
    ("Q", "O"): 0.25,
    ("U", "V"): 0.28,
    ("M", "N"): 0.30,
    ("C", "G"): 0.32,
}

CONFUSION_MATRIX: dict[tuple[str, str], float] = {}
for (a, b), cost in _RAW_CONFUSION_PAIRS.items():
    CONFUSION_MATRIX[(a, b)] = cost
    CONFUSION_MATRIX[(b, a)] = cost


def normalize_batch(raw: str | None) -> str:
    """Normalize a raw batch string by stripping common prefixes and non-alphanumeric chars."""
    if not raw:
        return ""
    s = raw.strip()
    # Iteratively strip prefixes like "B.No: " or "Batch No."
    for _ in range(2):
        updated = _BATCH_PREFIX_RE.sub("", s).strip()
        if updated == s:
            updated = _SHORT_B_PREFIX_RE.sub("", s).strip()
        s = updated
    s = s.upper()
    return _NON_ALNUM_RE.sub("", s)


def substitution_cost(c1: str, c2: str) -> float:
    """Return weighted substitution cost between two uppercase alphanumeric characters."""
    if c1 == c2:
        return 0.0
    return CONFUSION_MATRIX.get((c1, c2), 1.0)


def weighted_damerau_levenshtein(source: str, target: str) -> tuple[float, list[dict[str, Any]]]:
    """Compute weighted optimal string alignment distance and char-level diff ops."""
    m = len(source)
    n = len(target)

    dp = [[0.0] * (n + 1) for _ in range(m + 1)]
    back: list[list[tuple[str, int, int, float] | None]] = [[None] * (n + 1) for _ in range(m + 1)]

    for i in range(1, m + 1):
        dp[i][0] = float(i)
        back[i][0] = ("delete", i - 1, 0, 1.0)
    for j in range(1, n + 1):
        dp[0][j] = float(j)
        back[0][j] = ("insert", 0, j - 1, 1.0)

    for i in range(1, m + 1):
        for j in range(1, n + 1):
            sub_c = substitution_cost(source[i - 1], target[j - 1])
            cost_sub = dp[i - 1][j - 1] + sub_c
            cost_del = dp[i - 1][j] + 1.0
            cost_ins = dp[i][j - 1] + 1.0

            best = cost_sub
            op_name = "equal" if sub_c == 0.0 else ("confused" if sub_c < 1.0 else "substitute")
            op_tuple: tuple[str, int, int, float] = (op_name, i - 1, j - 1, sub_c)

            if cost_del < best:
                best = cost_del
                op_tuple = ("delete", i - 1, j, 1.0)
            if cost_ins < best:
                best = cost_ins
                op_tuple = ("insert", i, j - 1, 1.0)

            if (
                i > 1
                and j > 1
                and source[i - 1] == target[j - 2]
                and source[i - 2] == target[j - 1]
                and source[i - 1] != source[i - 2]
            ):
                cost_trans = dp[i - 2][j - 2] + 1.0
                if cost_trans < best:
                    best = cost_trans
                    op_tuple = ("transpose", i - 2, j - 2, 1.0)

            dp[i][j] = best
            back[i][j] = op_tuple

    # Backtrace alignment
    ops: list[dict[str, Any]] = []
    i, j = m, n
    while i > 0 or j > 0:
        step = back[i][j]
        if step is None:
            break
        op_name, pi, pj, op_cost = step
        if op_name in ("equal", "confused", "substitute"):
            ops.append(
                {
                    "op": op_name,
                    "input_char": source[pi],
                    "target_char": target[pj],
                    "cost": round(op_cost, 3),
                }
            )
        elif op_name == "delete":
            ops.append(
                {
                    "op": "delete",
                    "input_char": source[pi],
                    "target_char": "",
                    "cost": 1.0,
                }
            )
        elif op_name == "insert":
            ops.append(
                {
                    "op": "insert",
                    "input_char": "",
                    "target_char": target[pj],
                    "cost": 1.0,
                }
            )
        elif op_name == "transpose":
            ops.append(
                {
                    "op": "transpose",
                    "input_char": source[pi : pi + 2],
                    "target_char": target[pj : pj + 2],
                    "cost": 1.0,
                }
            )
        i, j = pi, pj

    ops.reverse()
    return round(dp[m][n], 4), ops


def match_batch(
    query_raw: str,
    alerts: list[dict[str, Any]],
    *,
    max_distance: float = 1.6,
    min_similarity: float = 0.72,
    near_limit: int = 5,
) -> dict[str, Any]:
    """Match a batch number against alert rows using exact + weighted fuzzy matching."""
    query_norm = normalize_batch(query_raw)
    if not query_norm:
        return {
            "query_raw": query_raw,
            "query_norm": "",
            "match_status": "NO_MATCH",
            "exact_matches": [],
            "near_matches": [],
            "best_match": None,
        }

    exact_matches: list[dict[str, Any]] = []
    near_candidates: list[dict[str, Any]] = []

    for alert in alerts:
        target_norm = alert.get("batch_no_norm") or normalize_batch(alert.get("batch_no_raw", ""))
        if not target_norm:
            continue

        if query_norm == target_norm:
            diff_ops = [
                {"op": "equal", "input_char": c, "target_char": c, "cost": 0.0}
                for c in query_norm
            ]
            exact_matches.append(
                {
                    "alert": alert,
                    "match_type": "EXACT",
                    "distance": 0.0,
                    "similarity": 1.0,
                    "char_diff": diff_ops,
                }
            )
            continue

        # Avoid noisy fuzzy matches on ultra-short 1-2 character inputs
        if len(query_norm) < 3 or len(target_norm) < 3:
            continue

        # Quick length bound pruning
        if abs(len(query_norm) - len(target_norm)) > 2:
            continue

        dist, diff_ops = weighted_damerau_levenshtein(query_norm, target_norm)
        max_len = max(len(query_norm), len(target_norm), 1)
        similarity = round(max(0.0, 1.0 - (dist / max_len)), 4)

        if dist <= max_distance and similarity >= min_similarity:
            near_candidates.append(
                {
                    "alert": alert,
                    "match_type": "NEAR_MATCH",
                    "distance": dist,
                    "similarity": similarity,
                    "char_diff": diff_ops,
                }
            )

    near_candidates.sort(key=lambda item: (item["distance"], -item["similarity"], item["alert"].get("id", 0)))
    near_matches = near_candidates[:near_limit]

    if exact_matches:
        status = "EXACT"
        best = exact_matches[0]
    elif near_matches:
        status = "NEAR_MATCH"
        best = near_matches[0]
    else:
        status = "NO_MATCH"
        best = None

    return {
        "query_raw": query_raw,
        "query_norm": query_norm,
        "match_status": status,
        "exact_matches": exact_matches,
        "near_matches": near_matches,
        "best_match": best,
    }
