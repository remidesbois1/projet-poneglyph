const rateLimit=require('express-rate-limit');
const {createAdminRateLimitSkip}=require('./auth');

function createRateLimiters({skipAdmin=createAdminRateLimitSkip(),limits={}}={}) {
  const create=(windowMs,max,message)=>rateLimit({windowMs,max,skip:skipAdmin,standardHeaders:true,legacyHeaders:false,message});
  return {
    globalLimiter:create(15*60*1000,limits.global??1000,{code:'API_RATE_LIMITED',error:'Trop de requêtes. Réessayez dans quelques minutes.'}),
    statsLimiter:create(60*60*1000,limits.stats??100,{error:'Too many requests, please try again later.'}),
    publicLimiter:create(15*60*1000,limits.public??500,{error:'Too many requests, please try again later.'}),
    loginLimiter:create(60*1000,limits.login??5,{error:'Trop de tentatives, réessayez dans 1 minute.'}),
  };
}
module.exports={createRateLimiters};
