"use client";

import { useCallback, useMemo, useRef, useState } from 'react';

export function getApiErrorMessage(error, fallback) {
    const reason = error?.response?.data?.error;
    if (typeof reason === 'string') return reason;
    if (error?.code === 'ERR_NETWORK' || error?.code === 'ECONNABORTED') return 'Serveur injoignable. Vérifiez votre connexion.';
    return error?.message || fallback;
}

const replaceData = (fresh) => fresh;

/**
 * One server resource kept per page id, so an answer or an update always lands on the page it belongs to.
 * `entries[pageId]` is absent while loading, then `{ status: 'ready' | 'error', data, error }`.
 * `merge(fresh, current)` decides what survives a reload.
 */
export function usePageResource(fetchResource, merge = replaceData) {
    const [entries, setEntries] = useState({});
    const requestsRef = useRef(new Map());

    const load = useCallback((pageId) => {
        const key = String(pageId);
        const requests = requestsRef.current;
        if (requests.has(key)) return;
        const request = Promise.resolve().then(() => fetchResource(pageId));
        requests.set(key, request);
        request.then((data) => {
            if (requests.get(key) !== request) return;
            setEntries(current => ({ ...current, [key]: { status: 'ready', data: merge(data, current[key]?.data) } }));
        }, (error) => {
            if (requests.get(key) !== request) return;
            requests.delete(key);
            setEntries(current => ({ ...current, [key]: { ...current[key], status: 'error', error: getApiErrorMessage(error) } }));
        });
    }, [fetchResource, merge]);

    const reload = useCallback((pageId) => {
        const key = String(pageId);
        requestsRef.current.delete(key);
        setEntries(current => (current[key] ? { ...current, [key]: { ...current[key], status: 'loading' } } : current));
        load(pageId);
    }, [load]);

    const update = useCallback((pageId, change) => {
        const key = String(pageId);
        setEntries(current => (current[key]?.data === undefined
            ? current
            : { ...current, [key]: { ...current[key], data: change(current[key].data) } }));
    }, []);

    return useMemo(() => ({ entries, load, reload, update }), [entries, load, reload, update]);
}
