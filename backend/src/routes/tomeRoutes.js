const express = require('express');
const router = express.Router();
const { supabaseAdmin } = require('../config/supabaseClient');
const { optionalAuthMiddleware } = require('../middleware/auth');
const { isStaffRequest } = require('../utils/mangaVisibility');
const { mangaQuerySchema, validateRequest } = require('../validation/requestSchemas');

router.get('/', optionalAuthMiddleware, validateRequest({ query: mangaQuerySchema }), async (req, res) => {
  const { manga } = req.validated.query;
  try {
    let query = supabaseAdmin
      .from('tomes')
      .select('id, numero, titre, cover_url, mangas!inner(slug)')
      .order('numero', { ascending: true });
    if (!await isStaffRequest(req)) query = query.eq('mangas.enabled', true);
    if (manga) query = query.eq('mangas.slug', manga);

    const { data, error } = await query;
    if (error) throw error;
    res.status(200).json(data);
  } catch (error) {
    console.error("Erreur lors de la récupération des tomes:", error.message);
    res.status(500).json({ error: "Une erreur est survenue sur le serveur." });
  }
});

module.exports = router;
