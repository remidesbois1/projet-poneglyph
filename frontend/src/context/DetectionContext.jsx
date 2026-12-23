"use client";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { startModelWorker } from '@/lib/modelWorker';
import { createOcrWorker } from '@/lib/ocrWorkers';

const DetectionContext = createContext();

export const useDetection = () => useContext(DetectionContext);

const IDLE = { status: 'idle', progress: 0, error: null };

/** Bubble detector shared by the annotation editor and the image search. Nothing starts before `loadDetectionModel`. */
export const DetectionProvider = ({ children }) => {
    const detectorRef = useRef(null);
    const [state, setState] = useState(IDLE);

    const stop = useCallback(() => {
        const detector = detectorRef.current;
        detectorRef.current = null;
        detector?.stop();
    }, []);
    useEffect(() => stop, [stop]);

    /** Resolves once the detector is usable, rejects with the reason. Calling it again after a failure retries. */
    const loadDetectionModel = useCallback(() => {
        if (detectorRef.current) return detectorRef.current.ready;
        const fail = (error) => {
            detectorRef.current = null;
            setState({ status: 'error', progress: 0, error: error.message });
        };
        try {
            detectorRef.current = startModelWorker(() => createOcrWorker('readernet-yolo'), {
                onProgress: ({ progress }) => setState({ status: 'loading', progress: Math.round(progress), error: null }),
                onFailure: fail,
            });
        } catch (error) {
            fail(error);
            const refused = Promise.reject(error);
            refused.catch(() => {});
            return refused;
        }
        setState({ status: 'loading', progress: 0, error: null });
        const { ready } = detectorRef.current;
        ready.then(() => setState({ status: 'ready', progress: 100, error: null }), () => {});
        return ready;
    }, []);

    const unloadDetectionModel = useCallback(() => {
        stop();
        setState(IDLE);
    }, [stop]);

    const detectBubbles = useCallback(async (imageBlob, { signal, debug = false } = {}) => {
        if (!detectorRef.current) throw new Error('Le détecteur de bulles n’est pas chargé.');
        const { boxes, debug: details } = await detectorRef.current.run({ imageBlob, debug }, { signal });
        return debug ? { boxes, debug: details } : boxes;
    }, []);

    const value = useMemo(() => ({
        detectionStatus: state.status,
        detectionError: state.error,
        downloadProgress: state.progress,
        loadDetectionModel,
        unloadDetectionModel,
        detectBubbles,
    }), [state, loadDetectionModel, unloadDetectionModel, detectBubbles]);

    return <DetectionContext.Provider value={value}>{children}</DetectionContext.Provider>;
};
