'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ocrBatchApi } from '@/lib/api';
import { useWorker } from '@/context/WorkerContext';
import { useTauriLocalOcrContext } from '@/context/TauriLocalOcrContext';
import { claimOcrResources } from '@/lib/ocrResourceOwnership';
import { createBatchAdapters, preflightModels } from '@/lib/ocrBatchAdapters';
import { batchConcurrency, executeBatch } from '@/lib/ocrBatchExecutor';
import { retryTransient } from '@/lib/ocrBatchRetry';
import { createTaskCommandBuffer } from '@/lib/ocrBatchCommandBuffer';
import { applyPreconditions } from '@poneglyph/shared/ocr-batch';

export const batchError = error => error?.response?.data?.error || error?.message || 'Le lot est indisponible.';
export function useOcrBatch() {
    const [state, setState] = useState(null), [jobs, setJobs] = useState([]), [catalog, setCatalog] = useState([]);
    const [error, setError] = useState(''), [running, setRunning] = useState(false), [activity, setActivity] = useState('');
    const current = useRef(null), lease = useRef(null), owner = useRef(null), queue = useRef(Promise.resolve());
    const controller = useRef(null), preparation = useRef(null), mounted = useRef(true);
    const commandBuffer = useRef(null);
    const [preparing,setPreparing]=useState(false);
    const local = useTauriLocalOcrContext(), worker = useWorker();
    const runtime = useRef({ local, worker });
    useEffect(() => { runtime.current = { local, worker }; }, [local, worker]);
    const accept = useCallback(next => {
        if (current.current?.job.id === next.job.id && current.current.job.revision > next.job.revision) return next;
        current.current = next; if (mounted.current) setState(next); return next;
    }, []);
    const reloadJobs = useCallback(async () => setJobs(await ocrBatchApi.list()), []);
    useEffect(() => {
        mounted.current = true; owner.current = crypto.randomUUID();
        Promise.all([ocrBatchApi.catalog(), ocrBatchApi.list()]).then(([models, list]) => {
            if (mounted.current) { setCatalog(models); setJobs(list); }
        }).catch(e => { if (mounted.current) setError(batchError(e)); });
        return () => { mounted.current = false; controller.current?.abort(); preparation.current?.abort(); commandBuffer.current?.close();commandBuffer.current=null; };
    }, []);
    const open = useCallback(async id => {
        if (controller.current) throw new Error('Mettez le lot actif en pause avant d’en ouvrir un autre.');
        setError(''); lease.current = null; accept(await ocrBatchApi.get(id));
    }, [accept]);
    const acquire = useCallback(async () => {
        if (!lease.current) lease.current = await ocrBatchApi.lease(current.current.job.id, { owner: owner.current });
        return lease.current;
    }, []);
    const sendCommand = useCallback((cmd, operationKey = crypto.randomUUID()) => {
        const jobId = current.current?.job.id;
        const operation = queue.current.catch(() => {}).then(async () => {
            if (jobId !== current.current?.job.id) throw new Error('Le lot actif a changé.');
            const ownership = await acquire();
            const next = await retryTransient(()=>ocrBatchApi.command(jobId, { command: cmd, lease: ownership, operationKey }));
            if (cmd.type === 'pause' || cmd.type === 'cancel') lease.current = null;
            return accept(next);
        });
        queue.current = operation; return operation;
    }, [acquire, accept]);
    const command = useCallback((cmd, operationKey = crypto.randomUUID()) => {
        commandBuffer.current ??= createTaskCommandBuffer(sendCommand);
        return commandBuffer.current.send(cmd,operationKey);
    },[sendCommand]);
    useEffect(() => {
        if (!state?.job.id) return;
        const id = state.job.id;
        const timer = setInterval(async () => {
            try {
                if (lease.current) await ocrBatchApi.lease(id, lease.current);
                const next = await ocrBatchApi.get(id);
                if (current.current?.job.id === id) accept(next);
            } catch (e) {
                controller.current?.abort(); lease.current = null;
                if (mounted.current) setError(batchError(e));
            }
        }, 20000);
        return () => clearInterval(timer);
    }, [state?.job.id, accept]);
    const create = async (chapterId, selection) => {
        if(preparation.current)throw new Error('Une préparation est déjà en cours.');
        const abort=new AbortController();preparation.current=abort;setPreparing(true);
        let created=false;
        try {
        setError(''); setActivity('Vérification des moteurs…');
        const selected = catalog.filter(m => [...selection.voterKeys, ...selection.discoveryKeys,'readernet-yolo'].includes(m.executionKey));
        let release, preflight;
        try {
            release=claimOcrResources(owner.current);
            runtime.current.worker.releaseIdleModels();
            for(const model of selected.filter(m=>m.runtime==='tauri')) {
                if(!runtime.current.local.isTauri)throw new Error('Ouvrez Poneglyph sur cet ordinateur pour utiliser le modèle local.');
                const diagnostics=await runtime.current.local.refreshLocalDiagnostics();
                abort.signal.throwIfAborted();
                const installed=diagnostics?.health?.models?.[model.executionKey==='suryaLocal'?'surya':'base']?.installed;
                if(!installed){
                    setActivity(`Téléchargement de ${model.label}…`);
                    const download=model.executionKey==='suryaLocal'?runtime.current.local.downloadLocalSuryaModel:runtime.current.local.downloadLocalTextModel;
                    const result=await download();
                    if(result?.error||result?.ok===false)throw new Error(result.error||'Le téléchargement du modèle a échoué.');
                    abort.signal.throwIfAborted();
                }
                setActivity(`Chargement de ${model.label}…`);
                const load=model.executionKey==='suryaLocal'?runtime.current.local.loadLocalSuryaModel:runtime.current.local.loadLocalTextModel;
                const result=await load({owner:owner.current});
                if(result?.error)throw new Error(result.error);
                abort.signal.throwIfAborted();
                if(!mounted.current)return null;
            }
            setActivity('Vérification des modèles…');
            preflight = await preflightModels(selected, runtime.current.local);
        } finally {release?.();}
        if (preflight.errors.length) throw new Error(preflight.errors.join('\n'));
        abort.signal.throwIfAborted();
        if(!mounted.current)return null;
        setActivity('Création de l’instantané et des empreintes des pages…');
        const next = await ocrBatchApi.create({ chapterId, operationKey: crypto.randomUUID(),
            config: { ...selection, availability: preflight.availability } });
        lease.current = null; accept(next);created=true;
        if(abort.signal.aborted){await command({type:'cancel'});await reloadJobs();return null;}
        setActivity(''); await reloadJobs();
        return mounted.current?next:null;
        } catch(error) {
            if(abort.signal.aborted&&!created){if(mounted.current)setActivity('Préparation annulée.');return null;}
            throw error;
        } finally {preparation.current=null;if(mounted.current)setPreparing(false);}
    };
    const run = async () => {
        if (controller.current||!mounted.current) return;
        const abort = new AbortController(); controller.current = abort; setRunning(true); setError('');
        let release, adapters;
        try {
            await acquire(); abort.signal.throwIfAborted();
            if (current.current.job.status === 'paused') await command({ type: 'resume' });
            release = claimOcrResources(owner.current);
            runtime.current.worker.releaseIdleModels();
            if (runtime.current.local.isTauri) await runtime.current.local.unloadLocalOcrModels({ owner: owner.current });
            abort.signal.throwIfAborted();
            const diagnostics=runtime.current.local.isTauri?await runtime.current.local.refreshLocalDiagnostics():null;
            const concurrency=batchConcurrency(diagnostics?.health,current.current.job.config);
            adapters = createBatchAdapters({ local: runtime.current.local, owner: owner.current, signal: abort.signal,
                onProgress: p => setActivity(`Chargement : ${Math.round(p.progress || 0)} % — ${p.file || ''}`) });
            await executeBatch({ getState: () => current.current, command, adapters, signal: abort.signal, ...concurrency,
                image: (pageId, signal) => ocrBatchApi.image(current.current.job.id, pageId, signal),
                onTask: (task, page) => setActivity(`Page ${page.number} · ${task.model.label || 'Détection et ordre ReaderNet'} · tentative ${task.attempt}`) });
            setActivity('L’analyse est terminée. Les résultats sont prêts à être vérifiés.');
        } catch (e) {
            if (!abort.signal.aborted) {
                setError(batchError(e));
                // Authorization/network failures preserve progress; do not run further tasks.
                try { await command({ type: 'pause' }); } catch { lease.current = null; }
            }
        } finally {
            try { await adapters?.dispose(); } catch (e) { if (mounted.current) setError(batchError(e)); }
            release?.(); controller.current = null; if (mounted.current) setRunning(false);
        }
    };
    const stop = async (cancel = false) => {
        controller.current?.abort();
        setActivity(cancel?'Annulation de l’analyse…':'Mise en pause… Votre progression est enregistrée.');
        await command({ type: cancel ? 'cancel' : 'pause' });
    };
    const apply = (pageId) => {
        const jobId=current.current?.job.id;
        const operation = queue.current.catch(() => {}).then(async () => {
            if(current.current?.job.id!==jobId)throw new Error('Le lot actif a changé.');
            const ownership=await acquire();
            // Stable per-job/page key makes retries across reloads recover a committed publication.
            return accept(await retryTransient(()=>ocrBatchApi.apply(current.current.job.id,pageId,{lease:ownership,operationKey:pageId})));
        }); queue.current=operation; return operation;
    };
    const applyAll = async () => {
        const snapshot=current.current,pages=snapshot.pages.filter(p=>!p.excluded&&!p.applied).sort((a,b)=>a.number-b.number);
        for(const page of pages)applyPreconditions(snapshot,page.id);
        for(let i=0;i<pages.length;i++) {
            if(!mounted.current||current.current?.job.id!==snapshot.job.id)throw new Error('Envoi interrompu. Les pages déjà envoyées sont conservées.');
            setActivity(`Envoi des pages : ${i+1}/${pages.length}`);
            await apply(pages[i].id);
        }
        setActivity('Toutes les pages vérifiées ont été envoyées.');
    };
    const approve = (operationKey) => {
        const jobId=current.current?.job.id;
        const operation=queue.current.catch(()=>{}).then(async()=>{
            if(current.current?.job.id!==jobId)throw new Error('Le lot actif a changé.');
            const ownership=await acquire();
            return accept(await retryTransient(()=>ocrBatchApi.approve(jobId,{lease:ownership,operationKey})));
        });queue.current=operation;return operation;
    };
    const dismiss=()=>{if(controller.current)return;current.current=null;lease.current=null;setState(null);setActivity('');setError('');reloadJobs().catch(e=>setError(batchError(e)));};
    const cancelPreparation=()=>{preparation.current?.abort();setActivity('Lancement annulé. Le chargement en cours se termine sans démarrer l’analyse.');};
    return { state, jobs, catalog, error, setError, running, preparing, cancelPreparation, activity, create, open, run, stop, command, apply, applyAll, approve, reloadJobs, dismiss };
}
