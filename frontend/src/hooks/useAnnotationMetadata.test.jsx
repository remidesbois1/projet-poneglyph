import { useState } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getMetadataSuggestions, savePageDescription } from '@/lib/api';
import { generatePageDescription } from '@/lib/geminiClient';
import { toast } from 'sonner';
import { useAnnotationMetadata } from './useAnnotationMetadata';

vi.mock('@/lib/api', () => ({ getMetadataSuggestions: vi.fn(), savePageDescription: vi.fn() }));
vi.mock('@/lib/geminiClient', () => ({ generatePageDescription: vi.fn() }));
vi.mock('@/context/MangaContext', () => ({ useManga: () => ({ currentManga: { titre: 'One Piece' } }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

const description = (content) => JSON.stringify({ content, metadata: { arc: 'Alabasta', characters: ['Luffy'] } });
const deferred = () => {
    let resolve; let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};
const setShowDescModal = vi.fn();
const setShowApiKeyModal = vi.fn();

function setup(initialPage) {
    return renderHook(() => {
        const [page, setPage] = useState(initialPage);
        const metadata = useAnnotationMetadata({
            page, setPage, imageRef: { current: {} }, showDescModal: true, setShowDescModal, setShowApiKeyModal,
        });
        return { page, setPage, ...metadata };
    });
}
const type = (result, content) => act(() => result.current.setFormData((form) => ({ ...form, content })));

describe('useAnnotationMetadata', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        getMetadataSuggestions.mockResolvedValue({ data: { arcs: [], characters: [] } });
        savePageDescription.mockResolvedValue({ data: { missing_embeddings: [] } });
    });

    it('starts empty on a page without description instead of keeping the previous text', () => {
        const { result } = setup({ id: 12, description: description('Page 12') });
        expect(result.current.formData.content).toBe('Page 12');
        act(() => result.current.setPage({ id: 13, description: null }));
        expect(result.current.formData).toEqual({ content: '', arc: '', characters: [] });
        expect(JSON.parse(result.current.jsonInput).content).toBe('');
    });

    it('saves without a Gemini key, to the page the text belongs to', async () => {
        const { result } = setup({ id: 12, description: null });
        type(result, 'Texte de la 12');
        await act(() => result.current.handleSaveDescription());
        expect(savePageDescription).toHaveBeenCalledWith(12, { content: 'Texte de la 12', metadata: { arc: '', characters: [] } });
        expect(setShowApiKeyModal).not.toHaveBeenCalled();
        expect(setShowDescModal).toHaveBeenCalledWith(false);
        expect(result.current.isDirty).toBe(false);
    });

    it('does not touch the next page when a slow save ends after navigation', async () => {
        const saving = deferred();
        savePageDescription.mockReturnValue(saving.promise);
        const { result } = setup({ id: 12, description: null });
        type(result, 'Texte de la 12');
        act(() => { void result.current.handleSaveDescription(); });
        act(() => result.current.setPage({ id: 13, description: null }));
        await act(async () => saving.resolve({ data: {} }));
        expect(result.current.page).toEqual({ id: 13, description: null });
        expect(result.current.formData.content).toBe('');
        expect(setShowDescModal).not.toHaveBeenCalled();
        // The page cache of the editor still serves the version loaded before the save.
        act(() => result.current.setPage({ id: 12, description: null }));
        expect(result.current.formData.content).toBe('Texte de la 12');
    });

    it('prefers a newer server version over an earlier local save', async () => {
        const { result } = setup({ id: 12, description: null });
        type(result, 'Ma version');
        await act(() => result.current.handleSaveDescription());
        act(() => result.current.setPage({ id: 12, description: description('Version corrigée') }));
        expect(result.current.formData.content).toBe('Version corrigée');
    });

    it('keeps the text and the window open when saving fails', async () => {
        savePageDescription.mockRejectedValue(new Error('network'));
        const { result } = setup({ id: 12, description: description('Avant') });
        type(result, 'Après');
        await act(() => result.current.handleSaveDescription());
        expect(result.current.formData.content).toBe('Après');
        expect(result.current.isDirty).toBe(true);
        expect(setShowDescModal).not.toHaveBeenCalled();
        expect(toast.error).toHaveBeenCalled();
    });

    it('gives a late AI answer to the page it was asked for', async () => {
        localStorage.setItem('google_api_key', 'key');
        const generation = deferred();
        generatePageDescription.mockReturnValue(generation.promise);
        const { result } = setup({ id: 12, description: null });
        act(() => { void result.current.handleGenerateAI(); });
        act(() => result.current.setPage({ id: 13, description: null }));
        await act(async () => generation.resolve({ data: { content: 'Scène de la 12', metadata: { arc: '', characters: [] } } }));
        expect(result.current.formData.content).toBe('');
        act(() => result.current.setPage({ id: 12, description: null }));
        expect(result.current.formData.content).toBe('Scène de la 12');
    });

    it('keeps typed text when the same page is refreshed', () => {
        const { result } = setup({ id: 12, statut: 'in_progress', description: null });
        type(result, 'En cours de frappe');
        act(() => result.current.setPage({ id: 12, statut: 'pending_review', description: null }));
        expect(result.current.formData.content).toBe('En cours de frappe');
    });

    it('refuses to save invalid JSON and says when indexing is incomplete', async () => {
        const { result } = setup({ id: 12, description: null });
        act(() => result.current.setTabMode('json'));
        act(() => result.current.handleJsonChange({ target: { value: '{' } }));
        expect(result.current.jsonInput).toBe('{');
        await act(() => result.current.handleSaveDescription());
        expect(savePageDescription).not.toHaveBeenCalled();
        act(() => result.current.handleJsonChange({ target: { value: description('Depuis le JSON') } }));
        savePageDescription.mockResolvedValue({ data: { missing_embeddings: ['embedding_gemini'] } });
        await act(() => result.current.handleSaveDescription());
        await waitFor(() => expect(toast.warning).toHaveBeenCalled());
        expect(toast.success).not.toHaveBeenCalled();
    });
});
