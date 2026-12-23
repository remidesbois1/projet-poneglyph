"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { UNSAVED_WORK_MESSAGE } from '@/hooks/useUnsavedWork';

/**
 * Id of the annotated page. Moving between pages rewrites the address without remounting the editor.
 * `guardRef.current.canLeave()` is asked before every page change; `hasUnsavedWork` also guards the
 * browser's Back button, which can leave the editor altogether.
 */
export function useAnnotatedPage({ routePageId, mangaSlug, guardRef }) {
    const [route, setRoute] = useState({ routePageId, pageId: routePageId });
    if (route.routePageId !== routePageId) setRoute({ routePageId, pageId: routePageId });
    const { pageId } = route;

    const goToPage = useCallback((nextPageId) => {
        if (String(nextPageId) === String(pageId) || !guardRef.current.canLeave()) return;
        window.history.pushState({}, '', `/${mangaSlug}/annotate/${nextPageId}`);
        setRoute(current => ({ ...current, pageId: String(nextPageId) }));
    }, [guardRef, mangaSlug, pageId]);

    const historyEntry = useRef(null);
    useEffect(() => {
        historyEntry.current = { url: window.location.href, state: window.history.state };
    }, [pageId]);

    useEffect(() => {
        const handlePopState = (event) => {
            const [, urlPageId] = /\/annotate\/([^/]+)$/.exec(window.location.pathname) ?? [];
            const { canLeave, hasUnsavedWork } = guardRef.current;
            const allowed = urlPageId
                ? canLeave()
                : !hasUnsavedWork || window.confirm(UNSAVED_WORK_MESSAGE);
            if (!allowed) {
                // The capture phase runs before the router's own listener, which must not see this navigation.
                event.stopImmediatePropagation();
                window.history.pushState(historyEntry.current.state, '', historyEntry.current.url);
            } else if (urlPageId) {
                setRoute(current => ({ ...current, pageId: urlPageId }));
            }
        };
        window.addEventListener('popstate', handlePopState, { capture: true });
        return () => window.removeEventListener('popstate', handlePopState, { capture: true });
    }, [guardRef]);

    return { pageId, goToPage };
}
