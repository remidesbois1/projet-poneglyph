const crypto = require('node:crypto');
const d = require('@poneglyph/shared/ocr-batch');
const uuid = () => crypto.randomUUID();
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const entity = (state, collection, id) => {
  const value = state[collection].find(x => x.id === id);
  d.invariant(value, 'invalid_membership', 'Cette ressource n’appartient pas à ce lot.'); return value;
};
const noAppliedPages = state => d.invariant(!state.pages.some(p => p.applied), 'application_started', 'L’application a commencé ; créez un nouveau lot pour modifier le plan.');
const editablePage = (state, id) => {
  const p = entity(state, 'pages', id); d.invariant(!p.excluded && !p.applied, 'page_read_only'); return p;
};
function invalidatePlan(state, page) {
  noAppliedPages(state); page.revision++; page.coverage = null;
  state.job.auditFrozen = false; state.job.expandedReview = false;
  for (const r of state.regions) { r.audit = null; if (r.decision) r.decision = { ...r.decision, auditOutcome: null }; }
}
function addTask(state, page, model, region = null) {
  const task = { id: uuid(), pageId: page.id, regionId: region?.id || null,
    regionRevision: region?.revision || null, pageRevision: page.revision, model,
    imageFingerprint: page.imageFingerprint, status: 'queued', attempt: 0, obsolete: false };
  task.identity = sha256(d.taskIdentity({ jobId: state.job.id, pageId: page.id, regionId: region?.id,
    revision: region?.revision || page.revision, imageFingerprint: page.imageFingerprint,
    cropFingerprint: region ? sha256(d.stableStringify([page.imageFingerprint, region.geometry, 'lossless-png-v1'])) : null, model }));
  state.tasks.push(task); return task;
}
function planDiscovery(state) {
  for (const p of state.pages.filter(p => !p.excluded)) {
    addTask(state, p, state.job.config.detector);
    for (const model of state.job.config.discovery) addTask(state, p, model);
  }
}
function reconcilePage(state, page) {
  if (page.discovered) return;
  const tasks = state.tasks.filter(t => t.pageId === page.id && !t.regionId && !t.obsolete)
    .sort((a,b)=>Number(b.model.task==='region-detection')-Number(a.model.task==='region-detection')||a.model.executionKey.localeCompare(b.model.executionKey));
  if (!tasks.every(t => t.status === 'finished')) return;
  const sources = tasks.map(t => {
    const p = state.predictions.find(p => p.taskId === t.id && p.attempt === t.attempt);
    return { id: t.model.executionKey, outcome: p.outcome, findings: p.findings || [] };
  });
  const result = d.reconcile({ sources, width: page.width, height: page.height,
    existing: page.baseline.map(b => ({ id: `bubble-${b.id}`, existingBubbleId: b.id, order: b.order,
      geometry: { x: b.x, y: b.y, w: b.w, h: b.h }, text: b.texte_propose })) });
  page.invalidFindings = result.invalid;
  page.discoveryErrors = result.diagnostics;
  for (const p of state.predictions.filter(p => p.pageId === page.id && !p.regionId && tasks.some(t=>t.id===p.taskId&&t.attempt===p.attempt))) {
    if (p.truncated === true || p.invalidBlocks) page.discoveryErrors.push({ source: p.executionKey, reason: p.truncated ? 'truncation' : 'malformed_output' });
  }
  for (const r of result.regions) {
    const region = { ...r, id: uuid(), pageId: page.id, revision: 1, imageFingerprint: page.imageFingerprint,
      geometry: Object.fromEntries(Object.entries(r.geometry).map(([k,v])=>[k,Math.round(v)])),
      flags: [...new Set(r.flags)], decision: null, history: [], historyCursor: -1, audit: null, retired: false };
    state.regions.push(region);
    for (const m of state.job.config.voters) addTask(state, page, m, region);
  }
  page.discovered = true;
}
function addReview(state, region, input, actor, now) {
  const decision = { ...d.reviewDecision(state, region, input, actor, now), id: uuid(), pageId: region.pageId, regionId: region.id };
  // A new sample/retry must not erase a previously observed incorrect agreement.
  if(decision.auditOutcome==='fail')state.job.auditFailureDetected=true;
  state.decisions.push(decision);
  region.history = [...region.history.slice(0, region.historyCursor + 1), decision.id];
  region.historyCursor = region.history.length - 1; region.decision = decision;
  return decision;
}

/** Authoritative reducer. Inputs are schema-validated at the HTTP boundary; membership and
 * policy are checked again here. The repository CAS commits only changed normalized rows. */
function transition(original, command, actor, now = new Date().toISOString()) {
  if(command.type==='task-batch') {
    d.invariant(Array.isArray(command.commands)&&command.commands.length>0&&command.commands.length<=6,'invalid_command_batch');
    return command.commands.reduce((next,cmd)=>{
      d.invariant(['start-task','result','retry'].includes(cmd.type),'invalid_command_batch');
      return transition(next,cmd,actor,now);
    },original);
  }
  const state = structuredClone(original), job = state.job;
  d.invariant(job.status !== 'cancelled', 'job_cancelled');
  const { type } = command;
  if (type === 'pause' || type === 'resume' || type === 'cancel') {
    if (type === 'resume') d.invariant(job.status === 'paused', 'invalid_transition');
    job.status = type === 'pause' ? 'paused' : type === 'cancel' ? 'cancelled' : 'running';
    // Cancelling and pausing fence pending requests; resume creates new attempts.
    for (const t of state.tasks.filter(t => t.status === 'running' && !t.obsolete)) {
      t.status = 'queued'; t.activeAttemptId = null;
    }
  } else if (type === 'start-task') {
    d.invariant(job.status === 'running', 'job_paused');
    const task = entity(state, 'tasks', command.taskId); editablePage(state, task.pageId);
    d.invariant(!task.obsolete && task.status !== 'finished', 'task_not_runnable');
    if (task.status === 'running') d.invariant(state.attempts.find(a=>a.id===task.activeAttemptId)?.fence !== original.job.fence,'task_already_running');
    d.invariant(!job.auditFrozen, 'audit_frozen');
    // A replaced/expired lease may restart an abandoned attempt, never reuse its ID.
    task.attempt++; task.status = 'running'; task.activeAttemptId = command.attemptId;
    d.invariant(!state.attempts.some(a => a.id === command.attemptId), 'duplicate_attempt');
    state.attempts.push({ id: command.attemptId, taskId: task.id, pageId: task.pageId, regionId: task.regionId,
      attempt: task.attempt, fence: original.job.fence, startedAt: now, finishedAt: null });
  } else if (type === 'result') {
    d.invariant(job.status === 'running', 'job_paused');
    const task = entity(state, 'tasks', command.taskId), page = editablePage(state, task.pageId);
    d.invariant(!task.obsolete && task.status === 'running' && task.activeAttemptId === command.attemptId, 'stale_attempt');
    const attempt = entity(state, 'attempts', command.attemptId);
    d.invariant(attempt.taskId === task.id && attempt.fence === original.job.fence, 'stale_fence');
    const result = command.result;
    d.invariant(result.imageFingerprint === page.imageFingerprint && result.artifactRevision === task.model.artifactRevision, 'stale_evidence');
    if (task.model.runtime === 'tauri' && ['text','no_text'].includes(result.outcome) && task.model.settings.maxNewTokens) {
      d.invariant(result.executionSettings?.maxNewTokens === task.model.settings.maxNewTokens
        && result.executionSettings?.dtype === task.model.settings.dtype && result.executionSettings?.backend === task.model.settings.backend,'runtime_changed');
    }
    if (task.regionId) {
      const region = entity(state, 'regions', task.regionId);
      d.invariant(region.revision === task.regionRevision && !region.retired, 'stale_region');
      d.invariant(result.regionRevision === region.revision, 'stale_region');
    }
    d.invariant(d.OUTCOMES.includes(result.outcome), 'invalid_outcome');
    d.invariant(result.outcome !== 'text' || (task.regionId ? d.normalize(result.text).length > 0 : Array.isArray(result.findings)), 'invalid_response');
    const prediction = { id: uuid(), taskId: task.id, pageId: page.id, regionId: task.regionId,
      regionRevision: task.regionRevision, attemptId: attempt.id, attempt: task.attempt,
      recognizerId: task.model.recognizerId, executionKey: task.model.executionKey,
      artifactRevision: task.model.artifactRevision, imageFingerprint: page.imageFingerprint,
      cropFingerprint: result.cropFingerprint || null, rawResponse: result.rawResponse ?? null,
      text: result.text ?? null, comparisonText: d.normalize(result.text), outcome: result.outcome,
      truncated: result.truncated ?? null, finishReason: result.finishReason ?? null,
      invalidBlocks: result.invalidBlocks ?? null, confidence: result.confidence ?? null,
      normalizationVersion: d.NORMALIZATION_VERSION, preprocessing: task.model.preprocessing,
      prompt: task.model.prompt, settings: task.model.settings, executionSettings: result.executionSettings || null, runtime: result.runtime,
      processing: result.processing || [], timings: result.timings || {}, error: result.error || null,
      provenance: 'client-reported', findings: result.findings || [], recordedAt: now };
    state.predictions.push(prediction); task.status = 'finished'; task.outcome = result.outcome;
    attempt.finishedAt = now; attempt.outcome = result.outcome;
    reconcilePage(state, page);
  } else if (type === 'retry-discovery') {
    const task=entity(state,'tasks',command.taskId),page=editablePage(state,task.pageId);
    noAppliedPages(state);
    d.invariant(!task.regionId&&!task.obsolete&&task.status==='finished'&&page.discovered,'task_not_retryable');
    d.invariant(command.confirmReset===true&&page.revision===command.pageRevision,'stale_page');
    invalidatePlan(state,page);
    for(const r of state.regions.filter(r=>r.pageId===page.id&&!r.retired)) {r.retired=true;r.revision++;r.decision=null;}
    for(const t of state.tasks.filter(t=>t.pageId===page.id&&t.regionId))t.obsolete=true;
    task.status='queued';task.activeAttemptId=null;
    page.discovered=false;page.invalidFindings=[];page.discoveryErrors=[];
  } else if (type === 'retry') {
    const task = entity(state, 'tasks', command.taskId), page = editablePage(state, task.pageId);
    noAppliedPages(state); d.invariant(!task.obsolete && task.status === 'finished', 'task_not_retryable');
    if(command.automatic) {
      const last=state.predictions.find(p=>p.taskId===task.id&&p.attempt===task.attempt);
      d.invariant(task.regionId&&last?.error?.retryable===true&&task.attempt<3,'retry_limit');
    }
    // Discovery retries would remap geometry. Require explicit region correction/new job after discovery.
    d.invariant(task.regionId || !page.discovered, 'discovery_already_reconciled', 'Vérifiez la couverture ou créez un nouveau lot pour relancer la découverte.');
    invalidatePlan(state, page);
    task.status = 'queued'; task.activeAttemptId = null;
    if (task.regionId) { const r = entity(state, 'regions', task.regionId); r.decision = null; r.history=[]; r.historyCursor=-1; }
    // The failed attempt remains visible. No auto decision until the pending retry settles.
  } else if (type === 'review') {
    const r = entity(state, 'regions', command.regionId), page = editablePage(state, r.pageId);
    if(r.audit) noAppliedPages(state);
    addReview(state, r, command, actor, now); page.coverage = null;
  } else if (type === 'undo' || type === 'redo') {
    const r = entity(state, 'regions', command.regionId), p = editablePage(state, r.pageId);
    if(r.audit) noAppliedPages(state);
    const cursor = r.historyCursor + (type === 'undo' ? -1 : 1);
    d.invariant(cursor >= -1 && cursor < r.history.length, 'no_history');
    r.historyCursor = cursor;
    r.decision = cursor === -1 ? null : entity(state, 'decisions', r.history[cursor]); p.coverage = null;
  } else if (type === 'geometry') {
    const page = editablePage(state, command.pageId); d.invariant(page.discovered, 'discovery_unfinished');
    d.invariant(page.revision === command.revision, 'stale_page');
    invalidatePlan(state, page);
    const old = command.replaceIds.map(id => entity(state, 'regions', id));
    d.invariant(state.regions.filter(r=>r.pageId===page.id&&!r.retired).length-old.length+command.geometries.length<=500,'page_too_complex');
    d.invariant(new Set(command.replaceIds).size === old.length && old.every(r => r.pageId === page.id && !r.retired && !r.existingBubbleId),
      'existing_annotation_conflict', 'Les annotations existantes doivent être conservées ; utilisez leur procédure de correction.');
    old.forEach(r => { r.retired = true; r.revision++; r.decision = null; });
    state.tasks.filter(t => command.replaceIds.includes(t.regionId)).forEach(t => { t.obsolete=true; });
    if (old.length===1 && command.geometries.length===1) {
      const r=old[0], geometry=command.geometries[0];
      d.invariant(d.validBox(geometry,page.width,page.height),'invalid_geometry');
      Object.assign(r,{geometry,retired:false,flags:[],history:[],historyCursor:-1,audit:null,
        sources:[...r.sources,{source:'human',actor,time:now,previousRevision:r.revision-1}]});
      for(const model of job.config.voters) addTask(state,page,model,r);
      return state;
    }
    for (const geometry of command.geometries) {
      d.invariant(d.validBox(geometry,page.width,page.height), 'invalid_geometry');
      const r={id:uuid(),pageId:page.id,revision:1,imageFingerprint:page.imageFingerprint,geometry,
        sources:[{source:'human',actor,time:now,replaces:command.replaceIds}],flags:[],existingBubbleId:null,
        decision:null,history:[],historyCursor:-1,audit:null,retired:false};
      state.regions.push(r); for(const model of job.config.voters) addTask(state,page,model,r);
    }
  } else if (type === 'coverage') {
    const p=editablePage(state,command.pageId); d.invariant(p.discovered && p.revision===command.revision,'stale_page');
    const regions=state.regions.filter(r=>r.pageId===p.id&&!r.retired).map(r=>({...r,decision:d.effectiveDecision(state,r)}));
    d.validateOrder(regions,command.order);
    d.invariant(command.order.length || command.textless===true,'textless_ack_required');
    p.coverage={revision:p.revision,order:command.order,textless:Boolean(command.textless),
      acknowledgeFindings:Boolean(command.acknowledgeFindings),actor,time:now};
  } else if (type === 'freeze-audit') {
    noAppliedPages(state); d.invariant(!job.auditFrozen,'audit_already_frozen');
    for(const a of d.auditAssignments(state)) {
      const r=entity(state,'regions',a.id); r.audit=a;
      // Prior review is not a disguised audit. Ask for explicit review of the frozen sample.
      r.decision=null; r.history=[]; r.historyCursor=-1;
    }
    job.auditFrozen=true;
  } else if (type === 'review-options') {
    noAppliedPages(state);
    d.invariant(typeof command.ignoreCase==='boolean'&&Number.isFinite(command.auditRate)&&command.auditRate>=0&&command.auditRate<=1,'invalid_configuration');
    job.reviewPreferencesHistory=[...(job.reviewPreferencesHistory||[]),{actor,time:now,
      before:{ignoreCase:job.config.ignoreCase===true,auditRate:job.config.auditRate??.05},
      after:{ignoreCase:command.ignoreCase,auditRate:command.auditRate}}];
    job.config={...job.config,ignoreCase:command.ignoreCase,auditRate:command.auditRate};
    job.expandedReview=false;
    // Keep all predictions and human decisions. Rebuild only the pending sample;
    // decisions already made by a human never become a new audit obligation.
    for(const r of state.regions)r.audit=null;
    if(job.auditFrozen)for(const a of d.auditAssignments(state)) {
      const r=entity(state,'regions',a.id);
      if(!['confirmed','corrected','rejected'].includes(r.decision?.kind))r.audit=a;
    }
  } else if (type === 'expand-review') {
    noAppliedPages(state); d.invariant(job.auditFrozen,'audit_not_frozen'); job.expandedReview=true;
  } else d.invariant(false,'unknown_command');
  return state;
}

function changes(before,after) {
  const patch={};
  for(const key of ['pages','regions','tasks','attempts','predictions','decisions']) {
    const previous=new Map(before[key].map(x=>[x.id,d.stableStringify(x)]));
    patch[key]=after[key].filter(x=>previous.get(x.id)!==d.stableStringify(x));
  }
  return patch;
}
function createOcrBatchService(repository) {
  // Briefly reuse this process's last committed task snapshot. SQL still checks
  // the live revision, role and lease on every write; any conflict drops it.
  // One entry, bounded to 8 MiB and two seconds without extending its lifetime.
  let taskSnapshot=null;
  return {
    async create(actor, chapterId, input, operationKey) {
      const config=d.freezeConfig(input);
      return repository.create({actor,chapterId,config,operationKey,planDiscovery});
    },
    async command(actor,jobId,lease,command,operationKey) {
      const traffic=['start-task','result','retry','task-batch'].includes(command.type);
      const cached=traffic&&taskSnapshot?.actor===actor&&taskSnapshot?.state.job.id===jobId
        &&taskSnapshot.owner===lease.owner&&taskSnapshot.fence===lease.fence&&taskSnapshot.expires>Date.now()?taskSnapshot:null;
      taskSnapshot=null;
      const [before,replay]=await Promise.all([cached?cached.state:repository.get(jobId,actor),repository.event(jobId,operationKey,actor)]);
      d.invariant(before,'job_not_found');
      const hash=sha256(d.stableStringify(command));
      if(replay) { d.invariant(replay.requestHash===hash,'idempotency_conflict'); return cached?repository.get(jobId,actor):before; }
      d.invariant(before.job.fence===lease.fence && before.job.leaseOwner===lease.owner,'stale_fence');
      const after=transition(before,command,actor);
      await repository.save({actor,jobId,lease,expectedRevision:before.job.revision,job:after.job,
        patch:changes(before,after),operationKey,requestHash:hash,type:command.type});
      // CAS has committed this exact reducer output. Task traffic need not reread
      // the whole chapter (including every previous raw prediction) a second time.
      if(traffic) {
        after.job.revision=before.job.revision+1;
        if(Buffer.byteLength(JSON.stringify(after))<=8*1024*1024)taskSnapshot={actor,owner:lease.owner,fence:lease.fence,
          expires:cached?.expires??Date.now()+2000,state:after};
        return after;
      }
      return repository.get(jobId,actor);
    },
    async apply(actor,jobId,pageId,lease,operationKey) {
      const state=await repository.get(jobId,actor);
      d.invariant(state,'job_not_found'); const page=entity(state,'pages',pageId);
      // A replay after commit is handled by SQL before baseline/precondition checks.
      if(!page.applied) {
        d.applyPreconditions(state,pageId);
        await repository.verifyImage(page);
      }
      const regions=state.regions.filter(r=>r.pageId===pageId&&!r.retired).map(r=>({...r,decision:d.effectiveDecision(state,r)}));
      return repository.apply({actor,jobId,pageId,lease,operationKey,expectedRevision:state.job.revision,regions});
    },
  };
}
module.exports={createOcrBatchService,transition,changes,planDiscovery,sha256};
