"use client";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { startModelWorker } from '@/lib/modelWorker';
import { OCR_MODELS } from '@/lib/ocrModels';
import { createOcrWorker } from '@/lib/ocrWorkers';

const WorkerContext = createContext();

export const useWorker = () => useContext(WorkerContext);

function omit(record, key) {
    const next = { ...record };
    delete next[key];
    return next;
}

/** Browser OCR models kept in memory, one worker each. */
export const WorkerProvider = ({ children }) => {
    const enginesRef = useRef(new Map());
    const [modelStates, setModelStates] = useState({});
    const setModelState = useCallback((key, state) => setModelStates(previous => ({ ...previous, [key]: state })), []);

    useEffect(() => {
        const engines = enginesRef.current;
        return () => {
            for (const engine of engines.values()) engine.stop();
            engines.clear();
        };
    }, []);

    /** Resolves once the model is usable, rejects with the reason. Calling it again after a failure retries. */
    const loadModel = useCallback((key) => {
        const engines = enginesRef.current;
        if (engines.has(key)) return engines.get(key).ready;
        const fail = (error) => {
            engines.delete(key);
            setModelState(key, { status: 'error', error: error.message });
        };
        let engine;
        try {
            if (OCR_MODELS[key]?.engine !== 'onnx') throw new Error(`Modèle navigateur inconnu : ${key}`);
            engine = startModelWorker(() => createOcrWorker(key), {
                modelKey: key,
                onProgress: ({ progress, file }) => setModelState(key, { status: 'loading', progress: Math.round(progress || 0), file: file || '' }),
                onFailure: fail,
            });
        } catch (error) {
            fail(error);
            const refused = Promise.reject(error);
            refused.catch(() => {});
            return refused;
        }
        engines.set(key, engine);
        setModelState(key, { status: 'loading', progress: 0, file: '' });
        engine.ready.then(() => setModelState(key, { status: 'ready', progress: 100 }), () => {});
        return engine.ready;
    }, [setModelState]);

    /** Stops the worker, which frees its memory and its GPU buffers and interrupts a download or a reading. */
    const unloadModel = useCallback((key) => {
        const engine = enginesRef.current.get(key);
        enginesRef.current.delete(key);
        engine?.stop();
        setModelStates(previous => (key in previous ? omit(previous, key) : previous));
    }, []);

    const runOcr = useCallback(async (key, image, { signal } = {}) => {
        const isBitmap = typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap;
        const engine = enginesRef.current.get(key);
        if (!engine) {
            if (isBitmap) image.close();
            throw new Error('Le modèle n’est pas chargé.');
        }
        return engine.run(isBitmap ? { imageBitmap: image } : { imageBlob: image }, { signal });
    }, []);

    const releaseIdleModels = useCallback(() => {
        const engines = enginesRef.current;
        if ([...engines.values()].some(engine => engine.isBusy())) throw new Error('Une inférence est encore active.');
        for (const engine of engines.values()) engine.stop();
        engines.clear();
        setModelStates({});
    }, []);

    const value = useMemo(() => ({ modelStates, loadModel, unloadModel, runOcr, releaseIdleModels }),
        [modelStates, loadModel, unloadModel, runOcr, releaseIdleModels]);

    return <WorkerContext.Provider value={value}>{children}</WorkerContext.Provider>;
};
