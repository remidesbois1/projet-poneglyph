"use client";

import { useCallback, useMemo } from 'react';
import { toast } from 'sonner';
import { createBubble, deleteBubble, getBubblesForPage, reorderBubbles, updateBubble } from '@/lib/api';
import { getApiErrorMessage, usePageResource } from '@/hooks/usePageResource';

const EDITABLE_FIELDS = ['x', 'y', 'w', 'h', 'texte_propose'];

/** A bubble the server does not know yet carries a text id; the server's own ids are numbers. */
export const isLocalBubble = (bubble) => typeof bubble?.id === 'string';

const pick = (bubble, fields) => Object.fromEntries(fields.map(field => [field, bubble[field]]));
const sortBubbles = (bubbles) => [...bubbles].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
const withoutSave = (bubble) => {
    const saved = { ...bubble };
    delete saved.save;
    return saved;
};

const fetchBubbles = (pageId) => getBubblesForPage(pageId).then(({ data }) => data ?? []);

function keepUnsavedBubbles(fresh, current = []) {
    const unsaved = new Map(current.filter(bubble => bubble.save).map(bubble => [bubble.id, bubble]));
    return sortBubbles([
        ...fresh.map(bubble => (unsaved.has(bubble.id) ? { ...bubble, save: unsaved.get(bubble.id).save } : bubble)),
        ...[...unsaved.values()].filter(isLocalBubble),
    ]);
}

/** Only a 4xx proves that nothing was written: after a lost connection or a 5xx the bubble may exist. */
function mayHaveBeenSaved(error) {
    const status = error?.response?.status;
    return error?.name !== 'ZodError' && !(status >= 400 && status < 500);
}

/**
 * Bubbles of every opened page, with their pending writes.
 * `bubble.save` describes a write the server has not confirmed:
 * - `{ status: 'pending' }` while it runs (`'deleting'` for a deletion, hidden from `bubblesOf`);
 * - `{ status: 'failed', error, patch, attempt }` once it failed (`attempt`: content that may still have been written). A new bubble keeps its text; an existing one
 *   shows the server's version again and holds the refused change in `patch`.
 */
export function usePageBubbles(userId) {
    const { entries, load, reload, update } = usePageResource(fetchBubbles, keepUnsavedBubbles);

    const replace = useCallback((pageId, bubbleId, change) => update(pageId, bubbles => sortBubbles(
        bubbles.map(bubble => (bubble.id === bubbleId ? change(bubble) : bubble))
    )), [update]);
    const drop = useCallback((pageId, bubbleId) => update(pageId, bubbles => bubbles.filter(bubble => bubble.id !== bubbleId)), [update]);

    const create = useCallback(async (pageId, bubble) => {
        const content = pick(bubble, EDITABLE_FIELDS);
        let attempt = bubble.save?.attempt;
        let isCreating = false;
        const local = { ...bubble, save: { status: 'pending' } };
        update(pageId, bubbles => (bubbles.some(({ id }) => id === local.id)
            ? bubbles.map(existing => (existing.id === local.id ? { ...existing, ...local } : existing))
            : [...bubbles, { ...local, order: Math.max(0, ...bubbles.map(({ order }) => order ?? 0)) + 1 }]));
        try {
            // An uncertain attempt may have reached the database: adopt that bubble instead of duplicating it.
            const committed = attempt && (await fetchBubbles(pageId)).find(existing => (
                existing.id_user_createur === userId && EDITABLE_FIELDS.every(field => existing[field] === attempt[field])
            ));
            const changed = committed ? EDITABLE_FIELDS.filter(field => committed[field] !== content[field]) : [];
            let saved = committed;
            if (changed.length) saved = (await updateBubble(committed.id, pick(content, changed))).data;
            else if (!committed) {
                attempt = content;
                isCreating = true;
                saved = (await createBubble({ id_page: pageId, ...content })).data;
            }
            update(pageId, bubbles => sortBubbles(bubbles
                .filter(existing => existing.id !== saved.id)
                .map(existing => (existing.id === local.id ? { ...withoutSave(existing), ...saved } : existing))));
            return true;
        } catch (error) {
            const reason = getApiErrorMessage(error, 'Enregistrement impossible.');
            replace(pageId, local.id, existing => ({
                ...existing, save: { status: 'failed', error: reason, attempt: isCreating && !mayHaveBeenSaved(error) ? undefined : attempt },
            }));
            toast.error('Bulle non enregistrée. Son texte est conservé dans la liste.', { description: reason });
            return false;
        }
    }, [replace, update, userId]);

    const change = useCallback(async (pageId, original, patch) => {
        replace(pageId, original.id, bubble => ({ ...bubble, ...patch, save: { status: 'pending' } }));
        try {
            const { data } = await updateBubble(original.id, patch);
            replace(pageId, original.id, bubble => ({ ...withoutSave(bubble), ...data }));
            return true;
        } catch (error) {
            const reason = getApiErrorMessage(error, 'Enregistrement impossible.');
            replace(pageId, original.id, bubble => ({
                ...bubble, ...pick(original, Object.keys(patch)), save: { status: 'failed', error: reason, patch },
            }));
            toast.error('Modification non enregistrée. L’ancienne version est rétablie.', { description: reason });
            return false;
        }
    }, [replace]);

    /** Creates or updates a bubble. `original` is the version currently shown for an existing one. */
    const save = useCallback(async (pageId, bubble, original) => {
        const edited = { ...bubble, texte_propose: bubble.texte_propose.trim() };
        if (isLocalBubble(bubble)) return create(pageId, { ...pick(edited, ['id', ...EDITABLE_FIELDS]), statut: 'Proposé', id_user_createur: userId, save: original?.save });
        if (!original) {
            toast.error('Cette bulle n’existe plus. Elle a été supprimée entre-temps.');
            return false;
        }
        const changed = EDITABLE_FIELDS.filter(field => edited[field] !== original[field]);
        if (changed.length) return change(pageId, original, pick(edited, changed));
        replace(pageId, original.id, withoutSave);
        return true;
    }, [change, create, replace, userId]);

    const retry = useCallback((pageId, bubble) => (
        isLocalBubble(bubble) ? create(pageId, bubble) : change(pageId, withoutSave(bubble), bubble.save.patch)
    ), [change, create]);

    /** Gives up a failed write: a new bubble disappears, an existing one keeps the server's version. */
    const discard = useCallback((pageId, bubble) => {
        if (isLocalBubble(bubble)) drop(pageId, bubble.id);
        else replace(pageId, bubble.id, withoutSave);
    }, [drop, replace]);

    const remove = useCallback(async (pageId, bubble) => {
        replace(pageId, bubble.id, existing => ({ ...existing, save: { status: 'deleting' } }));
        try {
            await deleteBubble(bubble.id);
            drop(pageId, bubble.id);
            toast.success('Bulle supprimée.');
        } catch (error) {
            replace(pageId, bubble.id, withoutSave);
            toast.error('La bulle n’a pas été supprimée.', { description: getApiErrorMessage(error) });
        }
    }, [drop, replace]);

    const move = useCallback((pageId, bubbleId, box) => replace(pageId, bubbleId, bubble => ({ ...bubble, ...box })), [replace]);

    const reorder = useCallback(async (pageId, orderedBubbles) => {
        const positions = orderedBubbles.map(({ id }, index) => ({ id, order: index + 1 }));
        const orderById = new Map(positions.map(({ id, order }) => [id, order]));
        update(pageId, bubbles => sortBubbles(bubbles.map(bubble => ({ ...bubble, order: orderById.get(bubble.id) ?? bubble.order }))));
        try {
            await reorderBubbles(pageId, positions);
        } catch (error) {
            toast.error('Impossible d’enregistrer l’ordre des bulles.', { description: getApiErrorMessage(error) });
            reload(pageId);
        }
    }, [reload, update]);

    const unsavedPages = useMemo(() => Object.entries(entries).flatMap(([pageId, { data = [] }]) => {
        const failed = data.filter(bubble => bubble.save?.status === 'failed').length;
        const pending = data.filter(bubble => bubble.save).length - failed;
        return failed || pending ? [{ pageId, failed, pending }] : [];
    }), [entries]);

    return { entries, unsavedPages, load, reload, save, retry, discard, remove, move, change, reorder };
}
