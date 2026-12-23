const express = require('express');
const { supabaseAdmin } = require('../config/supabaseClient');
const {
  PROMPT_KEYS,
  PROMPT_CONTENT_MAX_LENGTH,
  getDefaultPrompt,
  getPromptRegistry,
  getPromptContents,
  invalidatePromptCache,
} = require('../utils/promptRegistry');
const { adminOnly, adminRoute } = require('./adminRouteHelpers');

const router = express.Router();

const AI_MODEL_KEYS = [
  'model_ocr',
  'model_description',
  'model_chatgpt_ocr',
  'gemini_thinking_level',
  'chatgpt_reasoning_effort',
  'chatgpt_fast_mode',
];
const DEFAULT_MODELS = {
  model_ocr: 'gemini-2.5-flash-lite',
  model_description: 'gemini-3-flash-preview',
  model_chatgpt_ocr: 'gpt-5.6-luna',
  gemini_thinking_level: 'default',
  chatgpt_reasoning_effort: 'low',
  chatgpt_fast_mode: false,
};
const AI_MODEL_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/;
const GEMINI_THINKING_LEVELS = new Set(['default', 'none', 'minimal', 'low', 'medium', 'high']);
const OPENAI_REASONING_EFFORTS = new Set(['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

let aiModelsCache = null;
let aiModelsCacheTime = 0;
const CACHE_TTL = 60 * 1000;

async function getAiModelsFromDb() {
  const now = Date.now();
  if (aiModelsCache && (now - aiModelsCacheTime) < CACHE_TTL) {
    return aiModelsCache;
  }

  const { data, error } = await supabaseAdmin
    .from('app_settings')
    .select('key, value')
    .in('key', AI_MODEL_KEYS);

  if (error) throw error;

  const models = { ...DEFAULT_MODELS };
  (data || []).forEach(row => {
    models[row.key] = row.key === 'chatgpt_fast_mode' ? row.value === 'true' : row.value;
  });

  aiModelsCache = models;
  aiModelsCacheTime = now;
  return models;
}

router.get('/ai-models', adminOnly, adminRoute('admin_ai_models_read_failed', 'Erreur lors de la récupération des modèles IA.', async (req, res) => {
  const models = await getAiModelsFromDb();
  res.json(models);
}));

router.put('/ai-models', adminOnly, adminRoute('admin_ai_models_write_failed', 'Erreur lors de la mise à jour des modèles IA.', async (req, res) => {
  const {
    model_ocr,
    model_description,
    model_chatgpt_ocr,
    gemini_thinking_level,
    chatgpt_reasoning_effort,
    chatgpt_fast_mode,
  } = req.body;

  if (![model_ocr, model_description, model_chatgpt_ocr].every(value => typeof value === 'string' && AI_MODEL_ID_PATTERN.test(value.trim()))
      || !GEMINI_THINKING_LEVELS.has(gemini_thinking_level)
      || !OPENAI_REASONING_EFFORTS.has(chatgpt_reasoning_effort)
      || typeof chatgpt_fast_mode !== 'boolean') {
    return res.status(400).json({ error: 'Configuration IA invalide.' });
  }

  const updates = [
    { key: 'model_ocr', value: model_ocr.trim() },
    { key: 'model_description', value: model_description.trim() },
    { key: 'model_chatgpt_ocr', value: model_chatgpt_ocr.trim() },
    { key: 'gemini_thinking_level', value: gemini_thinking_level },
    { key: 'chatgpt_reasoning_effort', value: chatgpt_reasoning_effort },
    { key: 'chatgpt_fast_mode', value: String(chatgpt_fast_mode) },
  ];

  const { error } = await supabaseAdmin.from('app_settings').upsert(updates, { onConflict: 'key' });
  if (error) throw error;

  aiModelsCache = null;
  const models = await getAiModelsFromDb();
  res.json(models);
}));

router.get('/ai-models/public', adminRoute('public_ai_models_read_failed', 'Erreur lors de la récupération des modèles IA.', async (req, res) => {
  const models = await getAiModelsFromDb();
  res.json(models);
}));

router.get('/prompts', adminOnly, adminRoute('admin_prompts_read_failed', 'Erreur lors de la récupération des prompts.', async (req, res) => {
  const registry = await getPromptRegistry();
  const prompts = [...registry.values()]
    .map(({ content, ...prompt }) => ({ ...prompt, content }));
  res.json(prompts);
}));

router.put('/prompts', adminOnly, adminRoute('admin_prompts_write_failed', 'Erreur lors de la mise à jour des prompts.', async (req, res) => {
  const { prompts } = req.body;

  if (!prompts || typeof prompts !== 'object' || Array.isArray(prompts)) {
    return res.status(400).json({ error: "Corps de requête invalide : { prompts: { [key]: content } } attendu." });
  }

  const entries = Object.entries(prompts)
    .map(([key, content]) => ({ key, content: typeof content === 'string' ? content.trim() : '' }));

  if (entries.length === 0) {
    return res.status(400).json({ error: "Aucun prompt à mettre à jour." });
  }

  const invalid = entries.find(({ key, content }) => (
    !PROMPT_KEYS.has(key)
    || content.length === 0
    || content.length > PROMPT_CONTENT_MAX_LENGTH
  ));
  if (invalid) {
    return res.status(400).json({
      error: `Prompt invalide : « ${invalid.key} » (clé inconnue ou contenu vide / > ${PROMPT_CONTENT_MAX_LENGTH} caractères).`,
    });
  }

  for (const { key, content } of entries) {
    const fallback = getDefaultPrompt(key);
    const query = content === fallback.content
      ? supabaseAdmin.from('llm_prompts').delete().eq('key', key)
      : supabaseAdmin.from('llm_prompts').upsert({
        key,
        label: fallback.label,
        category: fallback.category,
        description: fallback.description,
        content,
        updated_by: req.user?.id ?? null,
      }, { onConflict: 'key' });
    const { error } = await query;
    if (error) throw error;
  }

  invalidatePromptCache();
  const registry = await getPromptRegistry();
  const updated = [...registry.values()]
    .map(({ content, ...prompt }) => ({ ...prompt, content }));
  res.json(updated);
}));

router.get('/prompts/public', adminRoute('public_prompts_read_failed', 'Erreur lors de la récupération des prompts.', async (req, res) => {
  res.json(await getPromptContents());
}));

module.exports = router;
