import { createOcrWorker } from './ocrWorkers';
import { normalize } from '@poneglyph/shared/ocr-batch';

export async function fingerprint(blob) {
    const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}
export async function losslessCrop(bitmap, geometry) {
    const { x, y, w, h } = geometry;
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext('2d').drawImage(bitmap, x, y, w, h, 0, 0, w, h);
    try { return await canvas.convertToBlob({ type: 'image/png' }); }
    finally { canvas.width=1;canvas.height=1; }
}
export async function preflightModels(models, local, { fetchImpl = fetch, gpu = globalThis.navigator?.gpu } = {}) {
    const diagnostics = models.some(m => m.runtime === 'tauri') ? await local.refreshLocalDiagnostics() : null;
    const adapter = gpu ? await gpu.requestAdapter({ powerPreference: 'high-performance' }) : null;
    const availability = {}, errors = [];
    for (const model of models) {
        try {
            if (!model.supported) throw new Error(model.unavailableReason);
            if (model.runtime === 'tauri') {
                const status = diagnostics?.health?.models?.[model.executionKey === 'suryaLocal' ? 'surya' : 'base'];
                if (!local.isTauri || !status?.installed || !status?.ready) throw new Error('Ouvrez Tauri et chargez ce modèle installé dans les réglages OCR.');
                if (status.unsafe_model_override) throw new Error('Les chemins de modèles non vérifiés ne sont pas utilisables pour ce lot.');
                if (status.artifact_revision !== model.artifactRevision) throw new Error('Mettez à jour le backend natif : révision du modèle non vérifiable.');
                if (!status.max_new_tokens || !status.dtype || !status.active_backend) throw new Error('Métadonnées du runtime natif incomplètes.');
                availability[model.executionKey] = { available: true, artifactRevision: model.artifactRevision,
                    maxNewTokens: status.max_new_tokens, dtype: status.dtype, backend: status.active_backend };
            } else {
                if (model.task==='region-detection') {
                    for(const file of ['bubble_detector.onnx','panel_detector.onnx','ordering.onnx']) {
                        const response=await fetchImpl(`https://huggingface.co/${model.repository}/resolve/${model.artifactRevision}/${file}`,{method:'HEAD',signal:AbortSignal.timeout(15000)});
                        if(!response.ok)throw new Error(`ReaderNet inaccessible (HTTP ${response.status}).`);
                    }
                    availability[model.executionKey]={available:true,artifactRevision:model.artifactRevision};continue;
                }
                if (model.runtime === 'webgpu' && !adapter?.features.has('shader-f16')) throw new Error('WebGPU avec FP16 requis dans ce navigateur.');
                const url = `https://huggingface.co/${model.repository}/resolve/${model.artifactRevision}/onnx/browser_manifest.json`;
                const response = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
                if (!response.ok) throw new Error(`Manifeste inaccessible (HTTP ${response.status}).`);
                const manifest = await response.json();
                if (!manifest || typeof manifest !== 'object') throw new Error('Manifeste invalide.');
                if(model.settings.maxNewTokens&&manifest.max_new_tokens!==model.settings.maxNewTokens)throw new Error('Réglages du manifeste incompatibles avec le registre.');
                availability[model.executionKey] = { available: true, artifactRevision: model.artifactRevision };
            }
        } catch (error) { errors.push(`${model.label} : ${error.message}`); }
    }
    return { availability, errors };
}

export function workerRequest(worker, payload, { signal, timeoutMs = 180000, onProgress = () => {}, ready = false } = {}) {
    return new Promise((resolve, reject) => {
        let timer;
        const cleanup = () => { clearTimeout(timer); worker.removeEventListener('message', message); worker.removeEventListener('error', failure); signal?.removeEventListener('abort', abort); };
        const finish = (fn, value) => { cleanup(); fn(value); };
        // Owned batch workers can be terminated even during model loading. No queued callback can restart them.
        const abort = () => { worker.terminate(); finish(reject, new DOMException('Lot interrompu.', 'AbortError')); };
        const failure = event => finish(reject, Object.assign(new Error(event.message || 'Worker OCR interrompu.'), { code: 'worker_crash' }));
        const message = ({ data }) => {
            if (ready && data.status === 'download_progress') onProgress(data);
            if (data.fatal) return finish(reject, Object.assign(new Error(data.error), { code: 'worker_crash' }));
            if (!ready && data.requestId !== payload.requestId) return;
            if (ready && data.status === 'ready') finish(resolve, data);
            else if (!ready && data.status === 'complete') finish(resolve, data);
            else if (data.status === 'error') finish(reject, new Error(data.error || 'Erreur du moteur.'));
        };
        worker.addEventListener('message', message); worker.addEventListener('error', failure);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) { abort(); return; }
        timer = setTimeout(() => { worker.terminate(); finish(reject, Object.assign(new Error('Délai du moteur dépassé.'), { code: 'timeout' })); }, timeoutMs);
        try { worker.postMessage(payload); } catch (error) { finish(reject, error); }
    });
}
export function failureOutcome(error) {
    const message = String(error?.message || 'Erreur du moteur.').slice(0, 1000);
    const outcome = error?.name === 'AbortError' ? 'cancelled' : error?.code === 'timeout' ? 'timeout' :
        /indisponible|not loaded|non chargé/i.test(message) ? 'unavailable' : error?.code === 'invalid_response' ? 'invalid_response' : 'provider_error';
    return { outcome, error: { code: error.code || outcome, message,
        retryable: outcome === 'timeout' || error.code === 'worker_crash' } };
}
export function adaptResult(data, task, page, cropFingerprint = null) {
    if (!data || typeof data !== 'object') throw Object.assign(new Error('Réponse OCR invalide.'), { code: 'invalid_response' });
    const model = task.model;
    let text = data.text ?? null, findings = [];
    if (model.task === 'region-detection') {
        if (!Array.isArray(data.boxes)) throw Object.assign(new Error('Détections absentes.'), { code: 'invalid_response' });
        findings = data.boxes.map((b, i) => ({ id: `${task.id}:${i}`, geometry: { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) },
            order: b.order || i + 1, originalCoordinates: [b.x,b.y,b.w,b.h], transform: 'original-xywh', text: '' }));
    } else if (model.task === 'page-transcription-with-regions') {
        if (!Array.isArray(data.bubbles)) throw Object.assign(new Error('Zones de page absentes.'), { code: 'invalid_response' });
        findings = data.bubbles.map((b, i) => { const [x1,y1,x2,y2] = b.bbox;
            const x=Math.round(x1*page.width/1000),y=Math.round(y1*page.height/1000);
            return { id:`${task.id}:${i}`,geometry:{x,y,w:Math.round(x2*page.width/1000)-x,h:Math.round(y2*page.height/1000)-y},
                text:b.content,order:b.order || i+1,originalCoordinates:b.bbox,transform:'xyxy-1000-to-original-v1' };
        });
    } else if (typeof text !== 'string') throw Object.assign(new Error('Transcription absente.'), { code: 'invalid_response' });
    const rawResponse = data.rawText ?? data.raw_text ?? (model.task === 'page-transcription-with-regions' ? data.text : null);
    if ((text?.length || 0)>10000 || (rawResponse?.length || 0)>120000 || findings.length>500)
        throw Object.assign(new Error('Sortie trop longue : revue et relance requises.'), { code:'invalid_response' });
    const artifactRevision = model.task === 'region-detection' ? model.artifactRevision : data.artifactRevision ?? data.artifact_revision;
    if (artifactRevision !== model.artifactRevision) throw Object.assign(new Error('Révision du moteur différente de la configuration gelée.'), { code:'revision_mismatch' });
    if (model.runtime!=='tauri'&&model.settings.maxNewTokens&&data.maxNewTokens!==model.settings.maxNewTokens)
        throw Object.assign(new Error('Limite de génération différente du registre.'),{code:'runtime_changed'});
    if (model.runtime==='tauri' && (data.max_new_tokens!==model.settings.maxNewTokens || data.dtype!==model.settings.dtype || data.active_backend!==model.settings.backend))
        throw Object.assign(new Error('Le runtime natif a changé. Rétablissez les réglages gelés puis relancez.'),{code:'runtime_changed'});
    // The manifest's own page parser has normalized whitespace; record that lineage.
    const processing = model.task === 'region-detection' ? [`detection-original-xywh; order-mode:${data.debug?.mode||'unknown'}`] :
        model.runtime === 'tauri' ? ['legacy-native-decoder-trim; pre-trim-raw-unavailable'] :
        model.task === 'page-transcription-with-regions' ? ['grounding-parser-nfc-whitespace'] : (data.processing || ['decoded-special-tokens-removed']);
    return { outcome: model.task === 'region-transcription' ? (normalize(text) ? 'text':'no_text') : (findings.length?'text':'no_text'),
        text: model.task === 'page-transcription-with-regions' ? null : text, rawResponse,
        artifactRevision, imageFingerprint: page.imageFingerprint,
        ...(task.regionId ? { regionRevision: task.regionRevision, cropFingerprint } : {}),
        truncated: data.tokenLimit ?? data.truncated ?? null, invalidBlocks: data.invalidBlocks ?? null,
        finishReason: data.tokenLimit === true ? 'token_limit' : null,
        runtime: model.runtime === 'tauri' ? `tauri:${data.active_backend}:${data.dtype}` : data.provider || 'browser-worker',
        executionSettings: { maxNewTokens: data.maxNewTokens ?? data.max_new_tokens ?? null, dtype: data.dtype ?? null, backend: data.active_backend ?? null,
            implementation: data.generation_engine ?? data.implementation ?? null },
        processing, timings: Object.fromEntries(Object.entries(data.timings || {}).filter(([,v])=>typeof v==='number'&&v>=0)), findings };
}

export function createBatchAdapters({ local, owner, signal, onProgress, workerFactory = createOcrWorker }) {
    let worker=null, activeKey=null, nativeActive=false;
    const dispose = async () => {
        worker?.terminate(); worker=null; activeKey=null;
        if (nativeActive) { await local.unloadLocalOcrModels({ owner }); nativeActive=false; }
    };
    return { dispose, fork: ({signal:forkSignal=signal}={}) => createBatchAdapters({local,owner,signal:forkSignal,onProgress,workerFactory}),
        async run(task,page,blob,cropHash) {
            signal.throwIfAborted(); const model=task.model;
            let modelLoadMs=0;
            if (activeKey!==model.executionKey) {
                const loadingAt=performance.now();
                await dispose(); signal.throwIfAborted();
                if (model.runtime==='tauri') {
                    const status=await (model.executionKey==='suryaLocal'?local.loadLocalSuryaModel:local.loadLocalTextModel)({owner});
                    nativeActive=true; signal.throwIfAborted();
                    if (status?.error) throw new Error(status.error);
                } else {
                    worker=workerFactory(model.executionKey);
                    await workerRequest(worker,{type:'init',modelKey:model.executionKey,options:{batch:model}},
                        {signal,ready:true,timeoutMs:600000,onProgress});
                }
                activeKey=model.executionKey;
                modelLoadMs=performance.now()-loadingAt;
            }
            signal.throwIfAborted();
            // Native requests cannot be aborted once sent. Keep resource ownership until they finish,
            // then fence their result before persistence. The UI reports this limitation.
            const inferenceAt=performance.now();
            const data=model.runtime==='tauri'
                ? await (model.executionKey==='suryaLocal'?local.runLocalSuryaOcrBlob:local.runLocalTextOcrBlob)(blob,{owner,prompt:model.promptText})
                : await workerRequest(worker,{type:'run',requestId:task.activeAttemptId,imageBlob:blob,literal:true,debug:true},{signal});
            signal.throwIfAborted();
            return adaptResult({...data,timings:{...data.timings,batchModelLoadMs:modelLoadMs,batchInferenceMs:performance.now()-inferenceAt}},task,page,cropHash);
        },
    };
}
