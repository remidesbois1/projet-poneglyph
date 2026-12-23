const express = require('express');
const { supabaseAdmin } = require('../config/supabaseClient');
const { bannedIpParamsSchema, bannedIpSchema } = require('../validation/adminSchemas');
const { validateRequest } = require('../validation/requestSchemas');
const { adminOnly, adminRoute } = require('./adminRouteHelpers');

const router = express.Router();

router.get('/banned-ips', adminOnly, adminRoute('admin_banned_ips_read_failed', 'Erreur lors de la récupération des adresses IP.', async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from('banned_ips')
    .select('ip, reason, created_at')
    .order('created_at', { ascending: false });
  if (error) throw error;
  res.json(data);
}));

router.post('/banned-ips', adminOnly, validateRequest({ body: bannedIpSchema }), adminRoute('admin_ip_ban_failed', 'Erreur lors du bannissement.', async (req, res) => {
  const { ip, reason } = req.validated.body;
  const { data, error } = await supabaseAdmin
    .from('banned_ips')
    .insert({ ip, reason: reason || null })
    .select()
    .single();
  if (error?.code === '23505') return res.status(409).json({ error: 'Cette adresse IP est déjà bannie.' });
  if (error) throw error;
  return res.status(201).json(data);
}));

router.delete('/banned-ips/:ip', adminOnly, validateRequest({ params: bannedIpParamsSchema }), adminRoute('admin_ip_unban_failed', 'Erreur lors du débannissement.', async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from('banned_ips')
    .delete()
    .eq('ip', req.validated.params.ip)
    .select('ip');
  if (error) throw error;
  if (!data?.length) return res.status(404).json({ error: 'Cette adresse IP n’est pas bannie.' });
  return res.json({ message: 'Adresse IP débannie.' });
}));

module.exports = router;
