const { supabaseAdmin } = require('../config/supabaseClient');

const STAFF_ROLES = new Set(['Admin', 'Modo']);

// A manga with enabled=false is only readable by staff, through every route.
const PAGE_VISIBILITY_EMBED = 'chapitres!inner(tomes!inner(mangas!inner(enabled)))';

const staffChecks = new WeakMap();

// Optional authentication verifies the user but not the role, so the role is always read from the database.
function isStaffRequest(req, client = supabaseAdmin) {
  if (!req.user?.id) return Promise.resolve(false);
  let check = staffChecks.get(req);
  if (!check) {
    check = (async () => {
      const { data, error } = await client.from('profiles').select('role').eq('id', req.user.id).maybeSingle();
      if (error) throw error;
      return STAFF_ROLES.has(data?.role);
    })();
    staffChecks.set(req, check);
  }
  return check;
}

function isPageHidden(page) {
  return page?.chapitres?.tomes?.mangas?.enabled !== true;
}

async function canReadPage(req, page, client) {
  return !isPageHidden(page) || isStaffRequest(req, client);
}

module.exports = { PAGE_VISIBILITY_EMBED, canReadPage, isPageHidden, isStaffRequest };
