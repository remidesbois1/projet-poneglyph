'use strict';
const { invariant, normalize, comparisonKey, decide, selectAudits } = require('./policy');
const { validateOrder } = require('./geometry');

function currentPredictions(state, region) { return state.predictions.filter(p => p.regionId === region.id && p.regionRevision === region.revision
  && (!state.tasks || state.tasks.some(t => t.id === p.taskId && !t.obsolete && t.status === 'finished' && t.attempt === p.attempt))); }
function decisionFor(state, region) {
  const vote=decide({ config: state.job.config, region, predictions: currentPredictions(state, region) });
  const existing=region.existingBubbleId&&state.pages.find(p=>p.id===region.pageId)?.baseline?.find(b=>b.id===region.existingBubbleId);
  // Model consensus must never silently rewrite an existing human annotation.
  if(vote.autoAccept&&existing&&existing.texte_propose!==vote.winner?.text)
    return {...vote,autoAccept:false,reasons:[...vote.reasons,'existing_annotation_conflict']};
  return vote;
}
function effectiveDecision(state, region) {
  if (region.retired) return { kind: 'retired' };
  if (region.decision?.revision === region.revision) return region.decision;
  const vote = decisionFor(state, region);
  return vote.autoAccept ? { kind: 'auto', text: vote.winner.text, revision: region.revision } : { kind: 'unresolved' };
}
function reviewDecision(state, region, input, actor, time) {
  invariant(!region.retired && region.revision === input.revision, 'stale_region');
  invariant(['confirmed', 'corrected', 'deferred', 'rejected'].includes(input.kind), 'invalid_decision');
  const vote = decisionFor(state, region);
  const evidenceMissing = vote.missing.length || vote.failures.length || vote.abstentions.length;
  if (['confirmed', 'corrected'].includes(input.kind)) {
    invariant(!vote.reasons.includes('stale_evidence'), 'stale_evidence');
    invariant(!evidenceMissing || input.acknowledgeIncomplete === true, 'incomplete_evidence_ack_required');
    invariant(typeof input.text === 'string' && normalize(input.text).length > 0 && input.text.length <= 10000, 'invalid_text');
    if (input.kind === 'confirmed') invariant(vote.groups.some(g => g.text === input.text), 'invalid_candidate');
  }
  if (input.kind === 'rejected') invariant(typeof input.reason === 'string' && input.reason.trim().length >= 3, 'rejection_reason_required');
  return { kind: input.kind, text: ['confirmed', 'corrected'].includes(input.kind) ? input.text : null,
    reason: input.reason || null, revision: region.revision, actor, time,
    incompleteEvidenceAcknowledged: Boolean(evidenceMissing && input.acknowledgeIncomplete),
    incorrectAgreement: Boolean(vote.autoAccept && ['confirmed','corrected','rejected'].includes(input.kind)
      && (input.kind==='rejected'||comparisonKey(input.text,state.job.config)!==comparisonKey(vote.winner.text,state.job.config))),
    // An incorrect consensus is an audit failure even when the correction is valid.
    auditOutcome: region.audit ? (comparisonKey(input.text,state.job.config) === comparisonKey(region.audit.candidate,state.job.config) && input.kind !== 'rejected' ? 'pass' :
      input.kind === 'deferred' ? null : 'fail') : null };
}
function inferenceSettled(state) {
  return state.pages.filter(p => !p.excluded).every(p => p.discovered)
    && state.tasks.filter(t => !t.obsolete).every(t => t.status === 'finished');
}
function auditAssignments(state) {
  invariant(inferenceSettled(state), 'inference_unfinished');
  const candidates = state.regions.filter(r => !r.retired && decisionFor(state, r).autoAccept);
  const selected = selectAudits(candidates.map(r => r.id), state.job.auditSeed, state.job.config.auditRate);
  return candidates.filter(r => selected.includes(r.id)).map(r => ({ id: r.id, revision: r.revision, candidate: decisionFor(state, r).winner.text }));
}
function applyPreconditions(state, pageId) {
  const page = state.pages.find(p => p.id === pageId);
  invariant(page && !page.excluded, 'page_unavailable');
  invariant(state.job.status !== 'cancelled', 'job_cancelled');
  invariant(inferenceSettled(state) && state.job.auditFrozen, 'audit_not_frozen');
  const auditsPending = state.regions.some(r => !r.retired && r.audit && !r.decision?.auditOutcome);
  invariant(!auditsPending, 'audit_pending');
  invariant(page.coverage?.revision === page.revision && page.coverage.actor, 'coverage_required');
  invariant(!page.invalidFindings?.length || page.coverage.acknowledgeFindings, 'invalid_findings_unresolved');
  invariant(!page.discoveryErrors?.length || page.coverage.acknowledgeFindings, 'discovery_failure_unresolved');
  const regions = state.regions.filter(r => r.pageId === pageId && !r.retired).map(r => ({ ...r, decision: effectiveDecision(state, r) }));
  invariant(regions.every(r => ['auto', 'confirmed', 'corrected', 'rejected'].includes(r.decision.kind)), 'review_pending');
  invariant(regions.every(r => !r.flags.length || page.coverage.acknowledgeFindings), 'structure_unresolved');
  validateOrder(regions, page.coverage.order);
  invariant(regions.some(r => r.decision.kind !== 'rejected') || page.coverage.textless === true, 'textless_ack_required');
  return regions.filter(r => r.decision.kind !== 'rejected');
}
function summarize(state) {
  const counts = { automaticallyAccepted: 0, humanConfirmed: 0, humanCorrected: 0, rejected: 0, deferred: 0,
    unresolved: 0, auditPending: 0, auditCompleted: 0, auditFailed: 0, inferenceFailed: 0,
    excludedPages: 0, appliedPages: 0, awaitingModeration: 0 };
  const names = { auto: 'automaticallyAccepted', confirmed: 'humanConfirmed', corrected: 'humanCorrected', rejected: 'rejected', deferred: 'deferred', unresolved: 'unresolved' };
  for (const r of state.regions.filter(r => !r.retired)) {
    counts[names[effectiveDecision(state, r).kind]]++;
    if (r.audit) { counts[r.decision?.auditOutcome ? 'auditCompleted' : 'auditPending']++; if (r.decision?.auditOutcome === 'fail') counts.auditFailed++; }
  }
  counts.inferenceFailed = state.tasks.filter(t => !t.obsolete && t.status === 'finished'
    && !['text', 'no_text'].includes(t.outcome)).length;
  counts.excludedPages = state.pages.filter(p => p.excluded).length;
  counts.appliedPages = state.pages.filter(p => p.applied).length;
  counts.awaitingModeration = state.pages.filter(p => p.applied && p.moderationStatus === 'pending_review').length;
  return counts;
}
module.exports = { currentPredictions, decisionFor, effectiveDecision, reviewDecision, inferenceSettled, auditAssignments, applyPreconditions, summarize };
