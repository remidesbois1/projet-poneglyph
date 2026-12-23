"use client";
import React, { createContext, useContext, useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { OCR_MODELS } from '@/lib/ocrModels';
import { assertOcrAccess, beginOcrOperation } from '@/lib/ocrResourceOwnership';
import { createOcrWorker } from '@/lib/ocrWorkers';

const WorkerContext = createContext();

export const useWorker = () => useContext(WorkerContext);

const DEFAULT_OCR_MODEL_KEY = 'indraBubble';

export const WorkerProvider = ({ children }) => {
    const entries = useRef(new Map());
    const [workers, setWorkers] = useState({});
    const [modelStates, setModelStates] = useState({});
    const [activeModelKey, setActiveModelKey] = useState(() => {
        if (typeof window !== 'undefined') {
            const storedKey = localStorage.getItem('ocrModelKey');
            return OCR_MODELS[storedKey] ? storedKey : DEFAULT_OCR_MODEL_KEY;
        }
        return DEFAULT_OCR_MODEL_KEY;
    });

    useEffect(() => () => {
        for (const entry of entries.current.values()) {
            entry.worker.terminate(); entry.releaseLoad?.();
            for (const release of entry.pending.values()) release();
        }
        entries.current.clear();
    }, []);

    const loadModel = useCallback((modelKey) => {
        assertOcrAccess();
        const key = modelKey || activeModelKey;
        if (OCR_MODELS[key]?.engine !== 'onnx') return;
        let entry = entries.current.get(key);
        if (entry?.status === 'loading' || entry?.status === 'ready') return;
        if (!entry) {
            const worker = createOcrWorker(key);
            entry = { worker, status: 'idle', pending: new Map() };
            entries.current.set(key, entry);
            const update = (state) => {
                entry.status = state.status;
                setModelStates(previous => ({ ...previous, [key]: { ...previous[key], ...state } }));
            };
            worker.addEventListener('message', ({ data }) => {
                if (data.status === 'ready' || (data.status === 'error' && !data.requestId)) { entry.releaseLoad?.(); entry.releaseLoad = null; }
                if (data.status === 'complete' || data.status === 'error') { entry.pending.get(data.requestId)?.(); entry.pending.delete(data.requestId); }
                if (data.status === 'download_progress') update({ status: 'loading', progress: Math.round(data.progress || 0), file: data.file || '' });
                if (data.status === 'ready') update({ status: 'ready', progress: 100 });
                if (data.status === 'error' && !data.requestId) update({ status: 'error', error: data.error });
            });
            worker.addEventListener('error', (event) => {
                entry.releaseLoad?.(); entry.releaseLoad = null;
                for (const release of entry.pending.values()) release(); entry.pending.clear();
                update({ status: 'error', error: event.message });
            });
            setWorkers(previous => ({ ...previous, [key]: worker }));
        }
        entry.status = 'loading';
        entry.releaseLoad = beginOcrOperation();
        setModelStates(previous => ({ ...previous, [key]: { status: 'loading', progress: 0 } }));
        entry.worker.postMessage({ type: 'init', modelKey: key });
    }, [activeModelKey]);

    const switchModel = useCallback((key) => {
        if (!OCR_MODELS[key]) return;
        localStorage.setItem('ocrModelKey', key);
        setActiveModelKey(key);
    }, []);

    const runOcr = useCallback(async (imageInput, requestId = null, modelKey = activeModelKey) => {
        assertOcrAccess();
        const entry = entries.current.get(modelKey);
        if (entry?.status !== 'ready') throw new Error(`${OCR_MODELS[modelKey]?.name || modelKey} n'est pas chargé.`);
        const isBitmap = typeof ImageBitmap !== 'undefined' && imageInput instanceof ImageBitmap;
        const payload = isBitmap
            ? { type: 'run', imageBitmap: imageInput, requestId }
            : { type: 'run', imageBlob: imageInput, requestId };
        const release = beginOcrOperation(); entry.pending.set(requestId, release);
        try { entry.worker.postMessage(payload, isBitmap ? [imageInput] : []); }
        catch (error) { release(); entry.pending.delete(requestId); throw error; }
    }, [activeModelKey]);

    const releaseIdleModels = useCallback(() => {
        for (const entry of entries.current.values()) {
            if (entry.status === 'loading' || entry.pending.size) throw new Error('Une inférence est encore active.');
        }
        for (const entry of entries.current.values()) entry.worker.terminate();
        entries.current.clear(); setWorkers({}); setModelStates({});
    }, []);

    const value = useMemo(() => ({
        workers,
        modelStates,
        worker: workers[activeModelKey] || null,
        modelStatus: modelStates[activeModelKey]?.status || (OCR_MODELS[activeModelKey]?.runtime === 'cloud' ? 'ready' : 'idle'),
        downloadProgress: modelStates[activeModelKey]?.progress || 0,
        loadModel,
        switchModel,
        runOcr,
        activeModelKey,
        releaseIdleModels,
    }), [workers, modelStates, loadModel, switchModel, runOcr, activeModelKey, releaseIdleModels]);

    return <WorkerContext.Provider value={value}>{children}</WorkerContext.Provider>;
};
