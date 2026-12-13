/** Word-level live diff between two dictation snapshots for smooth UI updates and fix effects. */

export type LiveWordKind = "keep" | "add" | "fix";

export interface LiveWordToken {
  word: string;
  kind: LiveWordKind;
  /** Up to 3 replaced words removed immediately before this fixed word, for a brief strikethrough fade. */
  replaced?: string[];
}

export interface LiveWordDiff {
  tokens: LiveWordToken[];
  corrected: boolean;
  removedTail: string[];
}

function lcsMatches(prev: readonly string[], next: readonly string[]): Array<[number, number]> {
  const m = prev.length;
  const n = next.length;
  if (m === 0 || n === 0) return [];

  // Guard against quadratic work on abnormally huge transcripts: fall back to prefix/suffix anchors.
  if (m * n > 20_000) {
    let prefix = 0;
    while (prefix < m && prefix < n && prev[prefix] === next[prefix]) prefix++;
    let suffix = 0;
    while (prefix + suffix < m && prefix + suffix < n && prev[m - 1 - suffix] === next[n - 1 - suffix]) suffix++;
    const matches: Array<[number, number]> = [];
    for (let i = 0; i < prefix; i++) matches.push([i, i]);
    for (let k = suffix; k > 0; k--) matches.push([m - k, n - k]);
    return matches;
  }

  const stride = n + 1;
  const dp = new Uint16Array((m + 1) * stride);
  for (let i = m - 1; i >= 0; i--) {
    const row = i * stride;
    const nextRow = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j--) {
      if (prev[i] === next[j]) {
        dp[row + j] = dp[nextRow + j + 1] + 1;
      } else {
        const down = dp[nextRow + j];
        const right = dp[row + j + 1];
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  const matches: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (prev[i] === next[j]) {
      matches.push([i, j]);
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return matches;
}

/** Diffs previous and next word arrays into kept, newly added, and corrected tokens. */
export function diffLiveWords(prev: readonly string[], next: readonly string[]): LiveWordDiff {
  const matches = lcsMatches(prev, next);
  const tokens: LiveWordToken[] = [];
  let corrected = false;
  let removedTail: string[] = [];

  let prevCursor = 0;
  let nextCursor = 0;

  const pushGap = (endPrev: number, endNext: number, isTail: boolean) => {
    const prevCount = endPrev - prevCursor;
    const nextCount = endNext - nextCursor;
    if (prevCount === 0 && nextCount === 0) return;

    if (prevCount > 0 && nextCount > 0) {
      corrected = true;
      const replaced = prev.slice(prevCursor, Math.min(endPrev, prevCursor + 3));
      for (let k = 0; k < nextCount; k++) {
        tokens.push(
          k === 0
            ? { word: next[nextCursor + k], kind: "fix", replaced }
            : { word: next[nextCursor + k], kind: "fix" }
        );
      }
    } else if (prevCount === 0 && nextCount > 0) {
      const kind: LiveWordKind = isTail ? "add" : "fix";
      if (!isTail) corrected = true;
      for (let k = 0; k < nextCount; k++) {
        tokens.push({ word: next[nextCursor + k], kind });
      }
    } else if (prevCount > 0 && nextCount === 0) {
      corrected = true;
      if (isTail) {
        removedTail = prev.slice(prevCursor, Math.min(endPrev, prevCursor + 3));
      }
    }
  };

  for (const [pi, ni] of matches) {
    pushGap(pi, ni, false);
    tokens.push({ word: next[ni], kind: "keep" });
    prevCursor = pi + 1;
    nextCursor = ni + 1;
  }

  pushGap(prev.length, next.length, true);

  return { tokens, corrected, removedTail };
}
