const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { createLoginClient, supabaseAdmin } = require('../config/supabaseClient');
const { authMiddleware } = require('../middleware/auth');
const { iterateById } = require('../utils/keysetPagination');
const { logger } = require('../utils/logger');
const { MAX_ROWS, isMissingFunction } = require('../utils/supabaseQueries');
const { validateRequest } = require('../validation/requestSchemas');
const { adminRoute } = require('./adminRouteHelpers');

const router = express.Router();

const LAST_ADMIN = '55000';
const BUBBLE_FIELDS = [
  'id', 'id_page', 'x', 'y', 'w', 'h', 'order', 'texte_ocr_brut', 'texte_propose', 'statut',
  'commentaire_moderation', 'created_at', 'validated_at',
];

const accountDeletionSchema = z.object({
  confirmation: z.literal('SUPPRIMER'),
  password: z.string().min(1).max(1_000),
}).strict();

// Counted per account, Admins included: each attempt tests a password.
const deletionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => req.user.id,
  standardHeaders: true,
  legacyHeaders: false,
  message: { code: 'ACCOUNT_DELETION_RATE_LIMITED', error: 'Trop de tentatives. Réessayez dans quelques minutes.' },
});

async function readProfile(user) {
  const { data, error } = await supabaseAdmin.from('profiles').select('id, username, role').eq('id', user.id).maybeSingle();
  if (error) throw error;
  return { ...data, email: user.email };
}

async function readBubbles(userId) {
  const bubbles = [];
  const query = () => supabaseAdmin.from('bulles').select(BUBBLE_FIELDS.join(', ')).eq('id_user_createur', userId);
  for await (const bubble of iterateById(query, { batchSize: MAX_ROWS })) bubbles.push(bubble);
  return bubbles;
}

// A snapshot is a whole database row: it may name another contributor.
function exportSnapshot(snapshot) {
  return snapshot && Object.fromEntries(BUBBLE_FIELDS.filter((field) => field in snapshot).map((field) => [field, snapshot[field]]));
}

async function readHistory(userId) {
  const history = [];
  for (;;) {
    const { data, error } = await supabaseAdmin
      .from('bubble_history')
      .select('id, bubble_id, action, old_data, new_data, comment, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(history.length, history.length + MAX_ROWS - 1);
    if (error) throw error;
    for (const entry of data) {
      history.push({ ...entry, old_data: exportSnapshot(entry.old_data), new_data: exportSnapshot(entry.new_data) });
    }
    if (data.length < MAX_ROWS) return history;
  }
}

async function checkPassword(user, password) {
  const client = createLoginClient();
  const { data, error } = await client.auth.signInWithPassword({ email: user.email, password });
  if (error) return !error.status || error.status === 429 || error.status >= 500 ? 'unavailable' : 'refused';
  // This session only proved the password: nobody will use it.
  await client.auth.signOut({ scope: 'local' });
  return data.user?.id === user.id ? 'accepted' : 'refused';
}

router.get('/export', authMiddleware, adminRoute('account_export_failed', 'L’export de vos données a échoué. Réessayez dans un instant.', async (req, res) => {
  const [profile, bubbles, history] = await Promise.all([
    readProfile(req.user), readBubbles(req.user.id), readHistory(req.user.id),
  ]);
  res.set('Cache-Control', 'private, no-store').attachment('poneglyph-mes-donnees.json').json({
    exported_at: new Date().toISOString(), profile, bubbles, bubble_history: history,
  });
}));

router.delete('/', authMiddleware, validateRequest({ body: accountDeletionSchema }), deletionLimiter, adminRoute('account_deletion_failed', 'La suppression du compte a échoué. Réessayez dans un instant.', async (req, res) => {
  const outcome = await checkPassword(req.user, req.validated.body.password);
  if (outcome === 'unavailable') {
    return res.status(503).json({ code: 'PASSWORD_CHECK_UNAVAILABLE', error: 'La vérification du mot de passe est temporairement indisponible. Réessayez dans un instant.' });
  }
  if (outcome === 'refused') {
    return res.status(401).json({ code: 'INVALID_CREDENTIALS', error: 'Mot de passe incorrect.' });
  }

  const { error } = await supabaseAdmin.rpc('anonymize_and_delete_user', { p_user: req.user.id });
  if (isMissingFunction(error)) {
    return res.status(503).json({ code: 'ACCOUNT_DELETION_UNAVAILABLE', error: 'La suppression de compte n’est pas encore disponible. Votre compte n’a pas été modifié.' });
  }
  if (error?.code === LAST_ADMIN) {
    return res.status(409).json({ code: 'LAST_ADMIN', error: 'Vous êtes le dernier administrateur. Nommez-en un autre avant de supprimer votre compte.' });
  }
  if (error) throw error;
  logger.info('account_deleted');
  return res.status(204).end();
}));

module.exports = router;
