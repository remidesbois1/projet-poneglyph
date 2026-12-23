"use client";

import { useCallback, useEffect } from 'react';

export const UNSAVED_WORK_MESSAGE = 'Votre travail en cours n’est pas enregistré. Quitter cette page le fera disparaître. Continuer ?';

// Messages of every mounted screen with work in progress, for navigation that is not a link (tabs).
const activeWork = new Set();

export function confirmLosingWork() {
    const [work] = activeWork;
    return !work || window.confirm(work.message);
}

function getLeavingLink(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
    const link = event.target.closest?.('a[href]');
    if (!link || link.target === '_blank' || link.hasAttribute('download')) return null;
    const url = new URL(link.href, window.location.href);
    const samePage = url.origin === window.location.origin && url.pathname === window.location.pathname;
    return samePage ? null : link;
}

/** Warns before a reload, a closed tab or a link click while `active`. Call `confirmLeave` before a router.push. */
export function useUnsavedWork(active, message = UNSAVED_WORK_MESSAGE) {
    useEffect(() => {
        if (!active) return undefined;
        const work = { message };
        activeWork.add(work);
        const onBeforeUnload = (event) => {
            event.preventDefault();
            event.returnValue = '';
        };
        // Capture phase: runs before next/link starts its own navigation.
        const onClick = (event) => {
            if (!getLeavingLink(event) || window.confirm(message)) return;
            event.preventDefault();
            event.stopPropagation();
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        document.addEventListener('click', onClick, true);
        return () => {
            activeWork.delete(work);
            window.removeEventListener('beforeunload', onBeforeUnload);
            document.removeEventListener('click', onClick, true);
        };
    }, [active, message]);

    return useCallback(() => !active || window.confirm(message), [active, message]);
}
