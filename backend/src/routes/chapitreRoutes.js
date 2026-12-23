const express = require('express');
const router = express.Router();
const { supabaseAdmin } = require('../config/supabaseClient');
const { optionalAuthMiddleware } = require('../middleware/auth');
const { isStaffRequest } = require('../utils/mangaVisibility');
const { checkStatus } = require('../utils/statusHelpers');
const { tomeIdParamsSchema, validateRequest } = require('../validation/requestSchemas');

router.get('/tome/:tomeId', optionalAuthMiddleware, validateRequest({ params: tomeIdParamsSchema }), async (req, res) => {
    try {
        const { data: tome, error } = await supabaseAdmin
            .from('tomes')
            .select('mangas!inner(enabled), chapitres(id, numero, titre, pages(statut))')
            .eq('id', req.validated.params.tomeId)
            .order('numero', { referencedTable: 'chapitres', ascending: true })
            .maybeSingle();
        if (error) throw error;
        if (!tome || (!tome.mangas.enabled && !await isStaffRequest(req))) {
            return res.status(404).json({ error: 'Tome non trouvé.' });
        }

        return res.status(200).json(tome.chapitres.map(({ pages, ...chapitre }) => ({
            ...chapitre,
            global_status: checkStatus(pages),
        })));
    } catch (error) {
        console.error('Erreur liste des chapitres:', error);
        return res.status(500).json({ error: 'Erreur lors de la récupération des chapitres.' });
    }
});

module.exports = router;
