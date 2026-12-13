// next-step.mjs - the one fix to make first when a gate refuses, and the shot
// it falls in. finish-film prints it last as NEXT STEP and keeps it in
// <run>/next-step.json, so a refused run never has to guess what to change.
//
// The shot list comes from check-scene.mjs --shots-out: [{ shot, t0, t1,
// entry ("FILM.shots[3]"), layout, words }], one per shot of a template.

// From a gate's own output: its "next" line, else its first "fail", else its
// last line.
export function firstFix(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const tagged = (tag) => lines.map((l) => l.match(new RegExp(`^\\s*${tag}\\s+(.*\\S)`))?.[1]).find(Boolean);
  return tagged("next") ?? tagged("fail") ?? lines.map((l) => l.trim()).filter(Boolean).at(-1) ?? "see its output above";
}

// From score.json: a fault that caps the film first (it fails however high
// the rest scores), else the fix for the lowest score, else the first fix.
export function scoreFix(score) {
  const fixes = (score?.fix ?? []).map((line) => ({ line, key: line.split(":")[0] }));
  // "capped: edges, blank - the film fails until..." names the faults.
  const capped = fixes.find((f) => f.key === "capped")?.line.replace(/^capped:\s*/, "").split(" - ")[0].split(/[\s,]+/) ?? [];
  const fault = fixes.find((f) => f.key !== "capped" && capped.includes(f.key));
  if (fault) return fault.line;
  const scores = score?.scores ?? {};
  const ranked = fixes.filter((f) => typeof scores[f.key] === "number").sort((a, b) => scores[a.key] - scores[b.key]);
  return (ranked[0] ?? fixes[0])?.line ?? "raise the lowest score above";
}

// The moment a fix names: a range's start ("3.0s-3.6s"), else a time after
// "at" or "from". A length ("holds 3.4s") is not a moment.
export function timeOf(fix) {
  const m = String(fix).match(/(\d+(?:\.\d+)?)s-\d/) ?? String(fix).match(/\b(?:at|from) (\d+(?:\.\d+)?)s\b/);
  return m ? Number(m[1]) : null;
}

export const shotAt = (plan, t) => (Number.isFinite(t) && Array.isArray(plan) ? plan.findLast((s) => t >= s.t0 - 1e-6) ?? null : null);

// The NEXT STEP line and the record kept for the run. A fix that already
// names its shot (check-scene adds "(shot N, ...") is not told twice.
export function nextStep(gate, fix, plan = null) {
  const at = timeOf(fix);
  const shot = shotAt(plan, at);
  const named = shot && !String(fix).includes(`(shot ${shot.shot}`);
  const where = named
    ? ` - in shot ${shot.shot}${shot.entry ? `, ${shot.entry}` : ""}${shot.layout ? ` (${shot.layout}${shot.words ? ` "${shot.words.slice(0, 40)}"` : ""})` : ""}`
    : "";
  return {
    line: `NEXT STEP (${gate}): ${fix}${where}`,
    record: { gate, fix, ...(shot ? { at, shot: shot.shot, entry: shot.entry, layout: shot.layout } : {}) },
  };
}
