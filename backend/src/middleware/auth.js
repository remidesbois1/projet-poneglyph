const { supabase, supabaseAdmin } = require('../config/supabaseClient');

function getBearerToken(req) {
  const authorization = req.headers.authorization;
  if (typeof authorization !== 'string') return null;

  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

function authUnavailable(res) {
  return res.status(503).json({
    code: 'SUPABASE_UNAVAILABLE',
    error: 'Vérification Supabase temporairement indisponible. Réessayez la reprise dans un instant.',
  });
}

function authRequired(res) {
  return res.status(401).json({ code: 'SUPABASE_AUTH_REQUIRED', error: 'Accès non autorisé : token manquant, invalide ou expiré.' });
}

function isTransientAuthError(error) {
  return error instanceof TypeError || error?.name === 'AuthRetryableFetchError'
    || error?.status === 0 || error?.status === 429 || error?.status >= 500
    || /fetch failed|failed to fetch|network|timeout|socket/i.test(error?.message || '');
}

// Request-local only: limiter exemption and route authorization share verification
// without caching tokens or roles across requests (including after demotion).
const identities = new WeakMap();
async function verifiedIdentity(req, {authClient = supabase, profileClient = supabaseAdmin, includeRole = true} = {}) {
  const token=getBearerToken(req);
  if(!token)return {failure:'required'};
  let entry=identities.get(req);
  if(!entry||entry.token!==token||entry.authClient!==authClient||entry.profileClient!==profileClient) {
    entry={token,authClient,profileClient};identities.set(req,entry);
    entry.identity=(async()=>{
      let result;
      try { result=await authClient.auth.getUser(token); }
      catch(error){return {failure:isTransientAuthError(error)?'unavailable':'required'};}
      if(result.error)return {failure:isTransientAuthError(result.error)?'unavailable':'required'};
      return result.data?.user?{user:result.data.user}:{failure:'required'};
    })();
  }
  const identity=await entry.identity;
  if(identity.failure||!includeRole)return identity;
  entry.profile ||= (async()=>{
    let result;
    try {result=await profileClient.from('profiles').select('role').eq('id',identity.user.id).maybeSingle();}
    catch{return {failure:'unavailable'};}
    if(result.error)return {failure:'unavailable'};
    return result.data?{user:{...identity.user,role:result.data.role}}:{failure:'profile_missing'};
  })();
  return entry.profile;
}

function createAdminRateLimitSkip(options={}) {
  return async req=>{
    const identity=await verifiedIdentity(req,options);
    // Never trust req.user, client role headers, or user-editable JWT metadata.
    return !identity.failure&&identity.user.role==='Admin';
  };
}

function createAuthMiddleware({ authClient = supabase, profileClient = supabaseAdmin, optional = false } = {}) {
  return async (req, res, next) => {
    if(optional&&!getBearerToken(req))return next();
    const result=await verifiedIdentity(req,{authClient,profileClient,includeRole:!optional});
    if(result.failure==='unavailable')return authUnavailable(res);
    if(result.failure==='required')return authRequired(res);
    if(result.failure==='profile_missing')return res.status(403).json({code:'SUPABASE_PERMISSION_DENIED',error:'Accès refusé : profil utilisateur introuvable.'});
    req.user=result.user;return next();
  };
}

const authMiddleware = createAuthMiddleware();
const optionalAuthMiddleware = createAuthMiddleware({ optional: true });

const roleCheck = (allowedRoles) => {
  return (req, res, next) => {
    const userRole = req.user?.role;
    if (userRole && allowedRoles.includes(userRole)) {
      next();
    } else {
      res.status(403).json({ code: 'SUPABASE_PERMISSION_DENIED', error: 'Accès refusé : permissions insuffisantes.' });
    }
  };
};

module.exports = { authMiddleware, createAuthMiddleware, createAdminRateLimitSkip, getBearerToken, optionalAuthMiddleware, roleCheck };
