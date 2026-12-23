"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchOriginalPageImage } from '@/lib/pageImageClient';
import { getSupabaseSession } from '@/lib/supabaseSession';

// The displayed page and its prefetched neighbours; an original weighs several megabytes.
const MAX_CACHED_IMAGES = 6;

/**
 * Original image of the annotated page. It depends on the account, not on the access token:
 * the token is read for each request, so a renewed session never reloads the editor.
 */
export function useAnnotationImage(pageId, userId) {
    const cacheRef = useRef(new Map());
    const [image, setImage] = useState(null);
    const [attempt, setAttempt] = useState(0);

    const getBlob = useCallback((targetPageId) => {
        const cache = cacheRef.current;
        const key = String(targetPageId);
        let request = cache.get(key);
        cache.delete(key);
        if (!request) {
            request = getSupabaseSession({ required: true, expectedUserId: userId })
                .then(session => fetchOriginalPageImage(targetPageId, session.access_token, { expectedUserId: userId }));
            request.catch(() => { if (cache.get(key) === request) cache.delete(key); });
        }
        cache.set(key, request);
        if (cache.size > MAX_CACHED_IMAGES) cache.delete(cache.keys().next().value);
        return request;
    }, [userId]);

    useEffect(() => {
        if (!pageId || !userId) return undefined;
        let active = true;
        let url = null;
        getBlob(pageId).then((blob) => {
            if (!active) return;
            url = URL.createObjectURL(blob);
            setImage({ pageId, url, error: null });
        }, (error) => {
            if (active) setImage({ pageId, url: null, error: error.message || 'Impossible de charger l’image originale.' });
        });
        return () => {
            active = false;
            if (url) URL.revokeObjectURL(url);
        };
    }, [attempt, getBlob, pageId, userId]);

    const prefetch = useCallback((targetPageId) => { getBlob(targetPageId).catch(() => {}); }, [getBlob]);
    const retry = useCallback(() => {
        cacheRef.current.delete(String(pageId));
        setImage(null);
        setAttempt(value => value + 1);
    }, [pageId]);

    const current = image?.pageId === pageId ? image : null;
    return { url: current?.url ?? null, error: current?.error ?? null, attempt, prefetch, retry };
}
