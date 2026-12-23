"use client";

import { useCallback, useEffect, useRef } from 'react';

/** Runs the local page-type model in its worker. `classify(pages, onProgress)` resolves with typed pages. */
export function usePageTypeClassifier() {
    const workerRef = useRef(null);
    const jobRef = useRef(null);

    useEffect(() => {
        const worker = new Worker(new URL('../../../../../workers/pageType.worker.js', import.meta.url));
        workerRef.current = worker;
        const settle = (action, value) => {
            const job = jobRef.current;
            jobRef.current = null;
            job?.[action](value);
        };
        worker.onmessage = ({ data }) => {
            const job = jobRef.current;
            if (!job || data.jobId !== job.id) return;
            if (data.type === 'progress') {
                job.predictions.set(data.pageId, data.prediction);
                job.onProgress(data.completed / data.total);
            } else if (data.type === 'completed') {
                settle('resolve', job.pages.map((page) => ({ ...page, pageType: job.predictions.get(page.id) })));
            } else if (data.type === 'error') {
                settle('reject', new Error(data.message));
            }
        };
        worker.onerror = (event) => settle('reject', event.error || new Error('Le worker de classification a échoué.'));
        return () => {
            worker.terminate();
            workerRef.current = null;
            settle('reject', new Error('Analyse annulée.'));
        };
    }, []);

    return useCallback((pages, onProgress) => new Promise((resolve, reject) => {
        if (!workerRef.current) {
            reject(new Error('Le worker de classification est indisponible.'));
            return;
        }
        const id = crypto.randomUUID();
        jobRef.current = { id, pages, predictions: new Map(), onProgress, resolve, reject };
        workerRef.current.postMessage({ type: 'classify', jobId: id, pages: pages.map(({ id: pageId, blob }) => ({ id: pageId, blob })) });
    }), []);
}
