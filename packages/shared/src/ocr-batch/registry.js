'use strict';
const registry = require('../model-registry.json');
const { invariant, NORMALIZATION_VERSION, DECISION_VERSION, votersOf } = require('./policy');
const LITERAL_PROMPT = 'Transcris exactement le texte visible. Conserve la casse, les accents, la ponctuation, les répétitions et les fautes. Ne corrige rien, ne traduis pas et ne complète pas le texte. Réponds uniquement par la transcription littérale.';

function capabilities() {
  return Object.entries(registry.models).flatMap(([registryId, model]) => (model.batch?.executions || []).map(e => ({
    registryId, label: model.display_name, repository: model.artifact.repository,
    recognizerId: model.batch.recognizerId, lineage: model.batch.lineage, task: model.batch.task,
    coordinateConvention: model.batch.coordinateConvention, preprocessing: model.batch.preprocessing,
    prompt: model.batch.prompt, resource: model.batch.resource, outputMetadata: model.batch.outputMetadata,
    supported: true, ...e,
    sourceCheckpoint: model.batch.sourceCheckpoint || model.artifact.revision,
    architecture: model.batch.architecture || model.batch.lineage,
  })));
}
function freezeConfig(input) {
  invariant(Array.isArray(input.voterKeys) && input.voterKeys.length > 0 && input.voterKeys.length <= 20, 'invalid_configuration');
  const catalog = capabilities();
  const resolve = (key, task) => {
    const model = catalog.find(m => m.executionKey === key);
    invariant(model?.supported && model.task === task, 'unavailable_engine', model?.unavailableReason || `Moteur indisponible : ${key}`);
    const availability = input.availability?.[key];
    invariant(availability?.available === true, 'unavailable_engine', `Vérifiez la disponibilité de ${model.label}.`);
    invariant(availability.artifactRevision === model.artifactRevision, 'revision_mismatch');
    if(model.runtime==='tauri') invariant(Number.isInteger(availability.maxNewTokens)&&availability.dtype&&availability.backend,'runtime_settings_required');
    return { ...model, availability: { source: 'client-reported', checkedAt: input.checkedAt || null },
      // Bounded configuration data, never paths, URLs, credentials or client-provided prompts.
      settings: { ...model.settings, ...(model.runtime === 'tauri' ? {
        maxNewTokens: availability.maxNewTokens, dtype: availability.dtype, backend: availability.backend,
      } : {}) }, ...(model.runtime === 'tauri' ? { prompt: 'literal-french-v1', promptText: LITERAL_PROMPT } : {}) };
  };
  const voters = input.voterKeys.map(k => resolve(k, 'region-transcription'));
  const discovery = (input.discoveryKeys || []).map(k => resolve(k, 'page-transcription-with-regions'));
  invariant(discovery.length <= 3 && new Set(input.discoveryKeys || []).size === discovery.length, 'invalid_configuration');
  const policy = input.policy || 'supermajority';
  invariant(['supermajority', 'unanimous', 'review-only'].includes(policy), 'invalid_policy');
  const supermajority = input.supermajority ?? 0.8, auditRate = input.auditRate ?? 0.05;
  invariant(Number.isFinite(supermajority) && supermajority >= 0.8 && supermajority <= 1, 'invalid_threshold');
  invariant(Number.isFinite(auditRate) && auditRate >= 0 && auditRate <= 1, 'invalid_audit_rate');
  invariant(input.ignoreCase === undefined || typeof input.ignoreCase === 'boolean', 'invalid_configuration');
  const detector = resolve('readernet-yolo','region-detection');
  const config = { voters, discovery, detector, policy, supermajority, auditRate, ignoreCase: input.ignoreCase ?? true,
    uncalibrated: true, normalizationVersion: NORMALIZATION_VERSION, decisionVersion: DECISION_VERSION,
    execution: 'full-ensemble', version: 1 };
  config.voters = votersOf(config);
  return config;
}
module.exports = { capabilities, freezeConfig, LITERAL_PROMPT };
