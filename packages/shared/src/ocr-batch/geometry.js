'use strict';
const { invariant } = require('./policy');

function validBox(b, width, height) {
  return b && ['x', 'y', 'w', 'h'].every(k => Number.isFinite(b[k])) && b.x >= 0 && b.y >= 0
    && b.w >= 1 && b.h >= 1 && b.x + b.w <= width && b.y + b.h <= height;
}
function geometryScore(a, b) {
  const intersection = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const aa = a.w * a.h, bb = b.w * b.h, containment = intersection / Math.min(aa, bb);
  const iou = intersection / (aa + bb - intersection);
  const distance = Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h / 2 - b.y - b.h / 2)
    / Math.max(Math.hypot(a.w, a.h), Math.hypot(b.w, b.h));
  const scale = Math.min(aa, bb) / Math.max(aa, bb);
  // A text zone may be nested in a larger speech bubble. Low IoU alone is not rejection.
  const compatible = (iou >= 0.35 || (containment >= 0.9 && distance <= 0.35 && scale >= 0.04));
  return compatible ? 0.5 * iou + 0.3 * containment + 0.15 * (1 - distance) + 0.05 * scale : 0;
}

// Maximum-weight bipartite assignment (Hungarian, with unmatched dummy columns).
// Ambiguous connected components are retained as structural conflicts BEFORE assigning.
function assignment(weights) {
  const n = weights.length, m = (weights[0]?.length || 0) + n;
  if (!n) return [];
  const u = Array(n + 1).fill(0), v = Array(m + 1).fill(0), p = Array(m + 1).fill(0), way = Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i; let j0 = 0;
    const minv = Array(m + 1).fill(Infinity), used = Array(m + 1).fill(false);
    do {
      used[j0] = true; const i0 = p[j0]; let delta = Infinity, j1 = 0;
      for (let j = 1; j <= m; j++) if (!used[j]) {
        const cur = -(weights[i0 - 1][j - 1] || 0) - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) { if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta; }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  return p.flatMap((i, j) => i && j && weights[i - 1][j - 1] > 0 ? [[i - 1, j - 1]] : []);
}

function reconcile({ sources, existing = [], width, height }) {
  const regions = [], invalid = [], diagnostics = [];
  const add = (finding, source, flags = []) => {
    const r = { sourceId: `${source}:${finding.id}`, geometry: finding.geometry, sources: [{ ...finding, source }],
      existingBubbleId: finding.existingBubbleId || null, flags, suggestedOrder: finding.order ?? null };
    regions.push(r); return r;
  };
  // Existing geometry takes precedence, then bubble detector, then page text-zone geometry.
  const ordered = [{ id: 'existing', outcome: 'text', findings: existing }, ...sources];
  for (const source of ordered) {
    if (!['text', 'no_text'].includes(source.outcome)) { diagnostics.push({ source: source.id, reason: 'discovery_failure' }); continue; }
    const good = [];
    for (const f of source.findings || []) {
      if (validBox(f.geometry, width, height)) good.push(f);
      else invalid.push({ source: source.id, finding: f, reason: 'invalid_coordinates' });
    }
    if (!regions.length) { good.forEach(f => add(f, source.id)); continue; }
    const prior = [...regions], weights = good.map(f => prior.map(r => geometryScore(f.geometry, r.geometry)));
    const ambiguousRows = new Set(), ambiguousCols = new Set();
    weights.forEach((row, i) => { if (row.filter(x => x > 0).length > 1) { ambiguousRows.add(i); row.forEach((w, j) => { if (w) ambiguousCols.add(j); }); } });
    prior.forEach((r, j) => { if (weights.filter(row => row[j] > 0).length > 1) {
      ambiguousCols.add(j); weights.forEach((row, i) => { if (row[j]) ambiguousRows.add(i); });
    } });
    // Propagate the conflict through the full connected component.
    let changed = true;
    while (changed) {
      const count = ambiguousRows.size + ambiguousCols.size;
      weights.forEach((row, i) => row.forEach((w, j) => { if (w && (ambiguousRows.has(i) || ambiguousCols.has(j))) {
        ambiguousRows.add(i); ambiguousCols.add(j);
      } })); changed = count !== ambiguousRows.size + ambiguousCols.size;
    }
    const matches = assignment(weights.map((row, i) => row.map((w, j) => ambiguousRows.has(i) || ambiguousCols.has(j) ? 0 : w)));
    const matched = new Set();
    for (const [i, j] of matches) {
      const r = prior[j]; r.sources.push({ ...good[i], source: source.id }); matched.add(i);
      if (r.suggestedOrder != null && good[i].order != null && r.suggestedOrder !== good[i].order) r.flags.push('reading_order_conflict');
    }
    ambiguousCols.forEach(j => prior[j].flags.push('split_merge_conflict'));
    good.forEach((f, i) => { if (!matched.has(i)) add(f, source.id, ambiguousRows.has(i) ? ['split_merge_conflict'] : []); });
  }
  return { regions, invalid, diagnostics, successfulEmpty: !regions.length && !invalid.length && !diagnostics.length };
}
function validateOrder(regions, ids) {
  const retained = regions.filter(r => !r.retired && r.decision?.kind !== 'rejected');
  invariant(ids.length === retained.length && new Set(ids).size === ids.length
    && retained.every(r => ids.includes(r.id)), 'incomplete_order', 'L’ordre doit contenir chaque zone conservée une seule fois.');
  return ids;
}
module.exports = { validBox, geometryScore, assignment, reconcile, validateOrder };
