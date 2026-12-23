'use strict';

// Equality is literal NFC plus collapse of Unicode whitespace to one ASCII space.
// Case folding is a separate, explicit comparison preference; raw evidence stays literal.
const NORMALIZATION_VERSION = 'nfc-whitespace-v1';
const DECISION_VERSION = 'literal-ensemble-v1';
const OUTCOMES = ['text', 'no_text', 'timeout', 'cancelled', 'unavailable', 'invalid_response', 'provider_error'];
const normalize = text => String(text ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();
const comparisonKey = (text, config) => config.ignoreCase === true ? normalize(text).toLowerCase() : normalize(text);
const uppercaseCount = text => (String(text).match(/\p{Lu}/gu) || []).length;
const stableStringify = value => JSON.stringify(sortObject(value));
function sortObject(value) {
  if (Array.isArray(value)) return value.map(sortObject);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, sortObject(value[k])]));
  return value;
}
function invariant(condition, code, message = code) {
  if (!condition) { const error = new Error(message); error.code = code; throw error; }
}
function votersOf(config) {
  const selected = [...config.voters].sort((a, b) => a.executionKey.localeCompare(b.executionKey));
  return selected.filter((model, i) => selected.findIndex(m => m.recognizerId === model.recognizerId) === i);
}
function threshold(config, n) {
  if (config.policy === 'unanimous' || n < 5) return n;
  return Math.ceil((config.supermajority ?? 0.8) * n);
}
function taskIdentity({ jobId, pageId, regionId = null, revision, imageFingerprint, cropFingerprint = null, model }) {
  return stableStringify({ jobId, pageId, regionId, revision, imageFingerprint, cropFingerprint,
    recognizerId: model.recognizerId, executionKey: model.executionKey, artifactRevision: model.artifactRevision,
    preprocessing: model.preprocessing, prompt: model.prompt, settings: model.settings, task: model.task });
}
function decide({ config, region, predictions }) {
  const voters = votersOf(config), n = voters.length;
  const reasons = new Set(region.flags || []), groups = new Map();
  const eligible = [], failures = [], abstentions = [], missing = [];
  for (const model of voters) {
    // Attempts are diagnostics, never voters. A task's latest attempt is authoritative.
    const records = predictions.filter(p => p.regionId === region.id && p.recognizerId === model.recognizerId
      && p.executionKey === model.executionKey).sort((a, b) => b.attempt - a.attempt || a.id.localeCompare(b.id));
    const p = records[0];
    if (!p) { missing.push(model.recognizerId); continue; }
    if (p.regionRevision !== region.revision || p.artifactRevision !== model.artifactRevision
      || p.imageFingerprint !== region.imageFingerprint || p.normalizationVersion !== NORMALIZATION_VERSION) {
      reasons.add('stale_evidence'); missing.push(model.recognizerId); continue;
    }
    if (!OUTCOMES.includes(p.outcome)) { reasons.add('invalid_response'); failures.push(model.recognizerId); continue; }
    if (p.truncated === true) reasons.add('truncation');
    if (p.invalidBlocks) reasons.add('malformed_output');
    if (p.association && p.association !== 'certain') reasons.add('uncertain_association');
    if (p.outcome === 'no_text' || (p.outcome === 'text' && !normalize(p.text))) { abstentions.push(model.recognizerId); continue; }
    if (p.outcome !== 'text') { failures.push(model.recognizerId); continue; }
    eligible.push(p);
    const key = comparisonKey(p.text, config);
    if (!groups.has(key)) groups.set(key, { key, members: [] });
    groups.get(key).members.push({ ...p, lineage: model.lineage });
  }
  if (missing.length) reasons.add('missing_evidence');
  if (failures.length) reasons.add('inference_failure');
  if (abstentions.length) reasons.add('abstention');
  const ranked = [...groups.values()].map(g => {
    g.members.sort((a, b) => a.recognizerId.localeCompare(b.recognizerId) || a.id.localeCompare(b.id));
    // Select an actual prediction, never synthesize a capitalized transcript.
    const representative = config.ignoreCase === true
      ? [...g.members].sort((a,b) => uppercaseCount(b.text)-uppercaseCount(a.text))[0] : g.members[0];
    return { key: g.key, text: representative.text, representativeId: representative.id,
      count: g.members.length, supporters: g.members.map(p => p.recognizerId),
      lineages: [...new Set(g.members.map(p => p.lineage).filter(x => x && x !== 'unknown'))].sort(),
      predictionIds: g.members.map(p => p.id) };
  }).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  const winner = ranked[0] || null, required = threshold(config, n);
  if (n < 2) reasons.add('single_voter');
  if (!winner || winner.count < required || ranked[1]?.count === winner.count) reasons.add('insufficient_agreement');
  if ((winner?.lineages.length || 0) < 2) reasons.add('insufficient_lineage_diversity');
  if (config.policy === 'review-only') reasons.add('shadow_policy');
  return { version: DECISION_VERSION, normalizationVersion: NORMALIZATION_VERSION, policy: config.policy,
    comparisonVersion: config.ignoreCase === true ? 'nfc-whitespace-lowercase-uppercase-preferred-v1' : NORMALIZATION_VERSION,
    uncalibrated: true, n, required, successful: eligible.length, failures, abstentions, missing,
    groups: ranked, winner, supporters: winner?.supporters || [],
    dissenters: eligible.filter(p => !winner?.supporters.includes(p.recognizerId)).map(p => p.recognizerId).sort(),
    reasons: [...reasons].sort(), autoAccept: reasons.size === 0 };
}

// FNV-1a is only a reproducible sampling rank, never a security/image hash.
function sampleRank(text) { let h = 2166136261; for (const c of text) h = Math.imul(h ^ c.codePointAt(0), 16777619); return h >>> 0; }
function selectAudits(ids, seed, rate = 0.05) {
  if (!ids.length || rate === 0) return [];
  return [...new Set(ids)].sort((a, b) => sampleRank(`${seed}:${a}`) - sampleRank(`${seed}:${b}`) || a.localeCompare(b))
    .slice(0, Math.max(1, Math.ceil(ids.length * rate)));
}
function alignedDiff(before, after, characters = false) {
  const tokens = text => characters ? Array.from(text) : (text.match(/\s+|[^\s]+/gu) || []);
  const a = tokens(before), b = tokens(after);
  // Bounded output: avoid quadratic allocation on malicious model text.
  if (a.length * b.length > 1_000_000) return [{ type: 'delete', text: before }, { type: 'insert', text: after }];
  const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
  let i = 0, j = 0; const result = [];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { result.push({ type: 'equal', text: a[i++] }); j++; }
    else if (j < b.length && (i === a.length || dp[i][j + 1] >= dp[i + 1][j])) result.push({ type: 'insert', text: b[j++] });
    else result.push({ type: 'delete', text: a[i++] });
  }
  return result;
}
module.exports = { NORMALIZATION_VERSION, DECISION_VERSION, OUTCOMES, normalize, comparisonKey, stableStringify, invariant,
  votersOf, threshold, taskIdentity, decide, selectAudits, alignedDiff };
