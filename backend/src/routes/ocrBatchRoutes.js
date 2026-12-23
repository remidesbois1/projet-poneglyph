const express=require('express');
const {z}=require('zod');
const {authMiddleware,roleCheck}=require('../middleware/auth');
const {createOcrBatchRepository}=require('../services/ocrBatchRepository');
const {createOcrBatchService}=require('../services/ocrBatchService');
const d=require('@poneglyph/shared/ocr-batch');
const schemas=require('../validation/ocrBatchSchemas');
const {exportRecords}=require('@poneglyph/shared/ocr-batch/evaluation');

function errorResponse(error) {
  if(error instanceof z.ZodError) return {status:422,code:'invalid_request',error:'Données du lot invalides.'};
  if(['PGRST202','PGRST205','42P01','42703','42883'].includes(error.code)) return {status:503,code:'migration_required',
    error:'Installez la migration 2026-10-24_add_ocr_batches.sql avant d’utiliser les lots OCR.'};
  if(error.code==='42501') return {status:403,code:error.code,error:'Accès refusé.'};
  if(['P0002','job_not_found'].includes(error.code)) return {status:404,code:error.code,error:'Lot introuvable.'};
  if(error.code) return {status:409,code:error.code,error:error.message};
  return {status:500,code:'batch_error',error:'Le lot OCR est temporairement indisponible.'};
}
const dto=state=>{
  const pages=state.pages.filter(p=>!p.excluded),pending=pages.filter(p=>!p.applied);
  const ready=pending.filter(p=>{try{d.applyPreconditions(state,p.id);return true;}catch{return false;}}).length;
  return {...state,summary:d.summarize(state),inferenceSettled:d.inferenceSettled(state),
    lifecycle:{inference:d.inferenceSettled(state)?'settled':state.job.status,
      review:pending.length===0?'finished':ready===pending.length?'ready':'pending',
      application:pending.length===0?'applied':pending.length===pages.length?'staged':'partial',readyPages:ready},
    regions:state.regions.map(r=>({...r,vote:d.decisionFor(state,r),effectiveDecision:d.effectiveDecision(state,r)}))};
};
function createOcrBatchRouter({repository=createOcrBatchRepository(),authenticate=authMiddleware,enabled=()=>process.env.OCR_BATCH_ENABLED==='true'}={}) {
  const router=express.Router(), service=createOcrBatchService(repository);
  router.use(authenticate,roleCheck(['Admin']),(_req,res,next)=>enabled()?next():res.status(503).json({code:'batch_disabled',error:'Les lots OCR sont désactivés. Activez OCR_BATCH_ENABLED après installation de la migration.'}));
  const handle=fn=>async(req,res)=>{ try {await fn(req,res);}catch(error){const e=errorResponse(error);res.status(e.status).json({code:e.code,error:e.error});} };
  router.get('/capabilities',handle(async(_req,res)=>res.json(d.capabilities())));
  router.get('/',handle(async(req,res)=>res.json(await repository.list(req.user.id))));
  router.post('/',handle(async(req,res)=>{const b=schemas.create.parse(req.body); res.status(201).json(dto(await service.create(req.user.id,b.chapterId,b.config,b.operationKey)));}));
  router.get('/:jobId',handle(async(req,res)=>res.json(dto(await repository.get(schemas.id.parse(req.params.jobId),req.user.id)))));
  router.get('/:jobId/export',handle(async(req,res)=>{
    const state=await repository.get(schemas.id.parse(req.params.jobId),req.user.id);
    const includePseudoLabels=req.query.includePseudoLabels==='true';
    res.set('Cache-Control','private, no-store').attachment(`ocr-batch-${state.job.id}.json`).json({
      jobId:state.job.id,independentGroundTruth:false,includePseudoLabels,records:exportRecords(state,{includePseudoLabels})});
  }));
  router.post('/:jobId/lease',handle(async(req,res)=>{
    const b=z.object({owner:schemas.id,fence:z.number().int().nonnegative().nullable().optional()}).strict().parse(req.body);
    res.json(await repository.lease(req.user.id,schemas.id.parse(req.params.jobId),b.owner,b.fence??null));
  }));
  router.post('/:jobId/commands',handle(async(req,res)=>{
    const b=z.object({lease:schemas.lease,operationKey:schemas.id,command:schemas.command}).strict().parse(req.body);
    res.json(dto(await service.command(req.user.id,schemas.id.parse(req.params.jobId),b.lease,b.command,b.operationKey)));
  }));
  router.post('/:jobId/pages/:pageId/apply',handle(async(req,res)=>{
    const b=z.object({lease:schemas.lease,operationKey:schemas.id}).strict().parse(req.body);
    res.json(dto(await service.apply(req.user.id,schemas.id.parse(req.params.jobId),schemas.id.parse(req.params.pageId),b.lease,b.operationKey)));
  }));
  router.get('/:jobId/pages/:pageId/image',handle(async(req,res)=>{
    const {buffer,contentType}=await repository.image(schemas.id.parse(req.params.jobId),schemas.id.parse(req.params.pageId),req.user.id,req.query.thumbnail==='1');
    res.set('Cache-Control','private, no-store').type(contentType).send(buffer);
  }));
  router.post('/:jobId/approve',handle(async(req,res)=>{
    const b=z.object({lease:schemas.lease,operationKey:schemas.id}).strict().parse(req.body);
    res.json(dto(await repository.approve(req.user.id,schemas.id.parse(req.params.jobId),b.lease,b.operationKey)));
  }));
  return router;
}
module.exports={createOcrBatchRouter,errorResponse,dto};
