import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBubble, deleteBubble, getBubblesForPage, reorderBubbles, updateBubble } from '@/lib/api';
import { usePageBubbles } from './usePageBubbles';

vi.mock('@/lib/api', () => ({
    createBubble: vi.fn(), deleteBubble: vi.fn(), getBubblesForPage: vi.fn(), reorderBubbles: vi.fn(), updateBubble: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const USER = 'user-1';
const stored = { id: 11, x: 10, y: 10, w: 50, h: 40, texte_propose: 'Ancien texte', order: 1, statut: 'Proposé', id_user_createur: USER };
const draft = { id: 'manual-1', x: 200, y: 10, w: 50, h: 40, texte_propose: 'Nouvelle bulle' };
const refused = (status, error) => Object.assign(new Error(error), { response: { status, data: { error } } });
const networkError = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });

async function openPage(pageId = '1') {
    const hook = renderHook(() => usePageBubbles(USER));
    act(() => hook.result.current.load(pageId));
    await waitFor(() => expect(hook.result.current.entries[pageId]?.status).toBe('ready'));
    const page = (id = pageId) => hook.result.current.entries[id].data;
    return { ...hook, page, find: (id) => page().find(bubble => bubble.id === id) };
}

describe('bubble writes', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        getBubblesForPage.mockResolvedValue({ data: [stored] });
    });

    it('marks a refused creation as unsaved, keeps its text, and saves it on retry', async () => {
        createBubble.mockRejectedValueOnce(refused(400, 'Zone hors de la page.'));
        const { result, page, find } = await openPage();
        await act(() => result.current.save('1', draft));
        expect(find('manual-1')).toMatchObject({ texte_propose: 'Nouvelle bulle', save: { status: 'failed', error: 'Zone hors de la page.' } });
        expect(result.current.unsavedPages).toEqual([{ pageId: '1', failed: 1, pending: 0 }]);

        createBubble.mockResolvedValueOnce({ data: { ...draft, id: 12, order: 2, statut: 'Proposé' } });
        await act(() => result.current.retry('1', find('manual-1')));
        expect(page().map(({ id }) => id)).toEqual([11, 12]);
        expect(find(12).save).toBeUndefined();
        expect(result.current.unsavedPages).toEqual([]);
        // The server refused the first attempt: nothing had to be looked up.
        expect(getBubblesForPage).toHaveBeenCalledOnce();
    });

    it('adopts a bubble that was written although its answer got lost', async () => {
        createBubble.mockRejectedValueOnce(networkError());
        const { result, page, find } = await openPage();
        await act(() => result.current.save('1', draft));
        expect(find('manual-1').save.status).toBe('failed');

        const written = { ...draft, id: 12, order: 2, statut: 'Proposé', id_user_createur: USER };
        getBubblesForPage.mockResolvedValue({ data: [stored, written] });
        updateBubble.mockResolvedValue({ data: { ...written, texte_propose: 'Corrigée' } });
        await act(() => result.current.save('1', { ...draft, texte_propose: 'Corrigée' }, find('manual-1')));
        expect(createBubble).toHaveBeenCalledOnce();
        expect(updateBubble).toHaveBeenCalledWith(12, { texte_propose: 'Corrigée' });
        expect(page().map(({ id, texte_propose }) => [id, texte_propose])).toEqual([[11, 'Ancien texte'], [12, 'Corrigée']]);
    });

    it('restores the text and the position the server still has, and retries the refused change', async () => {
        updateBubble.mockRejectedValue(refused(500, 'Base indisponible.'));
        const { result, find } = await openPage();
        let saving;
        act(() => { saving = result.current.save('1', { ...stored, texte_propose: 'Texte corrigé', x: 30 }, stored); });
        expect(find(11)).toMatchObject({ texte_propose: 'Texte corrigé', x: 30, save: { status: 'pending' } });
        await act(() => saving);
        expect(updateBubble).toHaveBeenCalledWith(11, { x: 30, texte_propose: 'Texte corrigé' });
        expect(find(11)).toMatchObject({ texte_propose: 'Ancien texte', x: 10, save: { status: 'failed', patch: { x: 30, texte_propose: 'Texte corrigé' } } });

        updateBubble.mockResolvedValueOnce({ data: { ...stored, texte_propose: 'Texte corrigé', x: 30 } });
        await act(() => result.current.retry('1', find(11)));
        expect(find(11)).toEqual({ ...stored, texte_propose: 'Texte corrigé', x: 30 });
    });

    it('updates the page the bubble belongs to when the answer arrives after a page change', async () => {
        let answer;
        createBubble.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
        const { result, page } = await openPage('1');
        let saving;
        act(() => { saving = result.current.save('1', draft); });
        getBubblesForPage.mockResolvedValue({ data: [{ ...stored, id: 21 }] });
        act(() => result.current.load('2'));
        await waitFor(() => expect(result.current.entries['2']?.status).toBe('ready'));
        await act(async () => { answer({ data: { ...draft, id: 12, order: 2 } }); await saving; });
        expect(page('1').map(({ id }) => id)).toEqual([11, 12]);
        expect(page('2').map(({ id }) => id)).toEqual([21]);
    });

    it('keeps unsaved bubbles when the page is read again', async () => {
        createBubble.mockRejectedValue(refused(400, 'Refusée.'));
        reorderBubbles.mockRejectedValue(refused(409, 'La page a changé.'));
        const { result, page } = await openPage();
        await act(() => result.current.save('1', draft));
        getBubblesForPage.mockResolvedValue({ data: [stored, { ...stored, id: 13, order: 3 }] });
        await act(() => result.current.reorder('1', [stored]));
        await waitFor(() => expect(page().map(({ id }) => id)).toEqual([11, 'manual-1', 13]));
    });

    it('discards an abandoned bubble and brings back one that could not be deleted', async () => {
        createBubble.mockRejectedValue(refused(400, 'Refusée.'));
        deleteBubble.mockRejectedValue(refused(403, 'Interdit.'));
        const { result, page, find } = await openPage();
        await act(() => result.current.save('1', draft));
        act(() => result.current.discard('1', find('manual-1')));
        expect(page().map(({ id }) => id)).toEqual([11]);
        await act(() => result.current.remove('1', stored));
        expect(page()).toEqual([stored]);
    });
});
