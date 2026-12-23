"use client";

import { useCallback, useEffect, useState } from 'react';
import { CHAPTER_COLOR_COUNT, restorePages } from '@/lib/tomeImport';

export const EMPTY_DRAFT = { pages: [], chapters: [], removedPages: [], warning: '' };

const isTextField = (element) => Boolean(element?.closest?.('input, textarea, select, [contenteditable="true"]'));

/** Pages, chapters and mouse/keyboard interactions of the organisation step. */
export function useTomeDraft({ locked, shortcutsEnabled }) {
    const [draft, setDraft] = useState(EMPTY_DRAFT);
    const [selectedIds, setSelectedIds] = useState(() => new Set());
    const [lastClickedId, setLastClickedId] = useState(null);
    const [lastRemovedIds, setLastRemovedIds] = useState(() => new Set());
    const [assigningId, setAssigningId] = useState(null);
    const [rangeStartId, setRangeStartId] = useState(null);
    const { pages } = draft;

    const stopAssigning = () => {
        setAssigningId(null);
        setRangeStartId(null);
    };
    const clearInteractions = () => {
        setSelectedIds(new Set());
        setLastClickedId(null);
        setLastRemovedIds(new Set());
        stopAssigning();
    };

    const clickPage = (pageId, event) => {
        const position = (id) => pages.findIndex((page) => page.id === id);
        const between = (from, to) => {
            const [start, end] = [position(from), position(to)].sort((left, right) => left - right);
            return new Set(pages.slice(start, end + 1).map((page) => page.id));
        };
        if (assigningId) {
            if (!rangeStartId) {
                setRangeStartId(pageId);
                return;
            }
            const range = between(rangeStartId, pageId);
            setDraft((current) => ({
                ...current, pages: current.pages.map((page) => (range.has(page.id) ? { ...page, chapterId: assigningId } : page)),
            }));
            stopAssigning();
            return;
        }
        const toggle = event.ctrlKey || event.metaKey;
        const next = event.shiftKey || toggle ? new Set(selectedIds) : new Set();
        if (event.shiftKey && lastClickedId) between(lastClickedId, pageId).forEach((id) => next.add(id));
        else if (toggle && next.has(pageId)) next.delete(pageId);
        else next.add(pageId);
        setSelectedIds(next);
        setLastClickedId(pageId);
    };

    const removeSelected = useCallback(() => {
        if (locked || !selectedIds.size) return;
        setDraft((current) => ({
            ...current,
            pages: current.pages.filter((page) => !selectedIds.has(page.id)),
            removedPages: [
                ...current.removedPages,
                ...current.pages.filter((page) => selectedIds.has(page.id)).map((page) => ({ ...page, removalReason: 'manual' })),
            ],
        }));
        setLastRemovedIds(selectedIds);
        setSelectedIds(new Set());
        setLastClickedId(null);
        setRangeStartId(null);
    }, [locked, selectedIds]);

    const restore = (restored) => {
        const ids = new Set(restored.map((page) => page.id));
        setDraft((current) => ({
            ...current,
            pages: restorePages(current.pages, restored, current.chapters),
            removedPages: current.removedPages.filter((page) => !ids.has(page.id)),
        }));
    };

    useEffect(() => {
        if (!shortcutsEnabled) return undefined;
        const onKeyDown = (event) => {
            if (event.key !== 'Delete' || isTextField(event.target)) return;
            event.preventDefault();
            removeSelected();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [removeSelected, shortcutsEnabled]);

    const addChapter = () => setDraft((current) => {
        const numero = Math.max(0, ...current.chapters.map((chapter) => Number(chapter.numero) || 0)) + 1;
        const colorIndex = current.chapters.length % CHAPTER_COLOR_COUNT;
        return { ...current, chapters: [...current.chapters, { id: crypto.randomUUID(), numero, titre: `Chapitre ${numero}`, colorIndex }] };
    });
    const changeChapter = (chapterId, changes) => setDraft((current) => ({
        ...current, chapters: current.chapters.map((chapter) => (chapter.id === chapterId ? { ...chapter, ...changes } : chapter)),
    }));
    const removeChapter = (chapterId) => {
        setDraft((current) => ({
            ...current,
            chapters: current.chapters.filter((chapter) => chapter.id !== chapterId),
            pages: current.pages.map((page) => (page.chapterId === chapterId ? { ...page, chapterId: null } : page)),
        }));
        if (assigningId === chapterId) stopAssigning();
    };
    const toggleAssigning = (chapterId) => {
        setRangeStartId(null);
        setAssigningId((current) => (current === chapterId ? null : chapterId));
    };

    return {
        draft, setDraft, selectedIds, assigningId, rangeStartId,
        lastRemovedPages: draft.removedPages.filter((page) => lastRemovedIds.has(page.id)),
        clearInteractions, stopAssigning, clickPage, removeSelected, restore,
        addChapter, changeChapter, removeChapter, toggleAssigning,
    };
}
