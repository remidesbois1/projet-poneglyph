const crypto = require('node:crypto');
const sharp = require('sharp');
const { supabaseAdmin } = require('../config/supabaseClient');
const { readPageImage } = require('../utils/pageStorage');
const { requirePageImageContentType } = require('../utils/pageImageMime');
const { readSafePageMetadata } = require('../utils/bubbleGeometry');
const { getOrientedImageDimensions } = require('../utils/pageImageDimensions');
const d = require('@poneglyph/shared/ocr-batch');
const { sha256 } = require('./ocrBatchService');

function createOcrBatchRepository({ client = supabaseAdmin, readImage = readPageImage } = {}) {
  const result = async request => { const {data,error}=await request; if(error) throw error; return data; };
  const rpc = (name, args) => result(client.rpc(name,args));
  const repo = {
    async get(id,actor) { return rpc('read_ocr_batch',{p_actor:actor,p_job:id}); },
    async list(actor) {
      const rows=await result(client.from('ocr_batch_jobs').select('id,chapter_id,status,revision,created_at,payload,chapter:chapitres(numero,titre)')
        .eq('created_by',actor).order('created_at',{ascending:false}).limit(50));
      return rows.map(({payload,chapter,...r})=>({...r,chapterNumber:chapter?.numero,chapterTitle:chapter?.titre,
        policy:payload.config.policy,voterCount:payload.config.voters.length}));
    },
    async event(id,key,actor) {
      const row=await result(client.from('ocr_batch_events').select('request_hash').eq('job_id',id).eq('actor_id',actor).eq('operation_key',key).maybeSingle());
      return row?{requestHash:row.request_hash}:null;
    },
    async create({actor,chapterId,config,operationKey,planDiscovery}) {
      const requestHash=sha256(d.stableStringify({chapterId,config}));
      const previous=await result(client.from('ocr_batch_jobs').select('id,request_hash').eq('created_by',actor).eq('operation_key',operationKey).maybeSingle());
      if(previous) { d.invariant(previous.request_hash===requestHash,'idempotency_conflict'); return repo.get(previous.id,actor); }
      const pages=await result(client.from('pages').select('id,id_chapitre,numero_page,url_image,statut').eq('id_chapitre',chapterId).order('numero_page'));
      d.invariant(pages?.length>0&&pages.length<=300,'invalid_chapter','Choisissez un chapitre de 1 à 300 pages.');
      const state={job:{id:crypto.randomUUID(),chapterId,status:'running',config,auditSeed:crypto.randomUUID(),auditFrozen:false,
        expandedReview:false,createdAt:new Date().toISOString()},pages:[],regions:[],tasks:[],attempts:[],predictions:[],decisions:[]};
      for(const p of pages) {
        const baseline=await rpc('ocr_batch_baseline',{p_page:p.id});
        d.invariant(baseline.length<=500,'page_too_complex','Limite de 500 zones par page.');
        const excluded=!['not_started','in_progress'].includes(p.statut);
        let fingerprint=null,width=null,height=null;
        if(!excluded) {
          const {buffer}=await readImage(p.url_image); requirePageImageContentType(buffer);
          const meta=getOrientedImageDimensions(await readSafePageMetadata(buffer)); fingerprint=sha256(buffer); width=meta?.width; height=meta?.height;
          d.invariant(width>0&&height>0&&width*height<=100_000_000,'image_too_large');
        }
        state.pages.push({id:crypto.randomUUID(),sourcePageId:p.id,number:p.numero_page,imageRef:p.url_image,
          imageFingerprint:fingerprint,width,height,baseline,baselineStatus:p.statut,revision:1,excluded,
          exclusionReason:excluded?'Page déjà soumise ou terminée.':null,discovered:false,coverage:null,applied:false});
      }
      d.invariant(state.pages.some(p=>!p.excluded),'no_editable_pages','Aucune page modifiable dans ce chapitre.');
      planDiscovery(state);
      const id=await rpc('begin_ocr_batch',{p_actor:actor,p_chapter:chapterId,p_operation:operationKey,p_hash:requestHash,
        p_job:state.job,p_pages:state.pages,p_tasks:state.tasks});
      return repo.get(id,actor);
    },
    lease(actor,id,owner,fence=null) { return rpc('lease_ocr_batch',{p_actor:actor,p_job:id,p_owner:owner,p_fence:fence}); },
    save({actor,jobId,lease,expectedRevision,job,patch,operationKey,requestHash,type}) {
      return rpc('save_ocr_batch',{p_actor:actor,p_job:jobId,p_owner:lease.owner,p_fence:lease.fence,p_revision:expectedRevision,
        p_payload:job,p_patch:patch,p_operation:operationKey,p_hash:requestHash,p_type:type});
    },
    async image(jobId,pageId,actor,thumbnail=false) {
      // get() enforces role/owner before reading a private storage reference.
      const state=await repo.get(jobId,actor), page=state.pages.find(p=>p.id===pageId);
      d.invariant(page&&!page.excluded,'invalid_membership');
      const snapshot=await result(client.from('ocr_batch_pages').select('image_ref').eq('job_id',jobId).eq('id',pageId).single());
      const {buffer}=await readImage(snapshot.image_ref);
      d.invariant(sha256(buffer)===page.imageFingerprint,'image_changed','L’image a changé depuis la création du lot.');
      const contentType=requirePageImageContentType(buffer);
      if(thumbnail) return {buffer:await sharp(buffer,{limitInputPixels:100_000_000}).rotate().resize({width:240,withoutEnlargement:true}).png().toBuffer(),contentType:'image/png'};
      return {buffer,contentType};
    },
    async verifyImage(page) {
      const current=await result(client.from('pages').select('url_image').eq('id',page.sourcePageId).single());
      const {buffer}=await readImage(current.url_image);
      d.invariant(sha256(buffer)===page.imageFingerprint,'image_changed');
    },
    async apply({actor,jobId,pageId,lease,operationKey,expectedRevision,regions}) {
      await rpc('apply_ocr_batch_page',{p_actor:actor,p_job:jobId,p_page:pageId,p_owner:lease.owner,p_fence:lease.fence,
        p_revision:expectedRevision,p_operation:operationKey,p_regions:regions});
      return repo.get(jobId,actor);
    },
    async approve(actor,jobId,lease,operationKey) {
      const state=await repo.get(jobId,actor);
      await rpc('approve_ocr_batch',{p_actor:actor,p_job:jobId,p_owner:lease.owner,p_fence:lease.fence,
        p_revision:state.job.revision,p_operation:operationKey});
      return repo.get(jobId,actor);
    },
  };
  return repo;
}
module.exports={createOcrBatchRepository};
