import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAdminBubblesForPage, getAdminHierarchy } from '@/lib/api';
import { fetchOriginalPageThumbnail } from '@/lib/pageImageClient';
import AdminDataPage from './page';

const auth = vi.hoisted(() => ({ session: null }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/context/MangaContext', () => ({ useManga: () => ({ mangaSlug: 'one-piece', currentManga: { titre: 'One Piece' } }) }));
vi.mock('@/lib/api', () => ({ getAdminBubblesForPage: vi.fn(), getAdminHierarchy: vi.fn(), getBubbleHistory: vi.fn() }));
vi.mock('@/lib/pageImageClient', () => ({ fetchOriginalPageThumbnail: vi.fn() }));
vi.mock('@/lib/supabaseSession', () => ({ getSupabaseSession: vi.fn(async () => auth.session) }));
vi.mock('@/components/AdminCatalogActions', () => ({ default: ({ kind, onChanged }) => <button type="button" onClick={onChanged}>{`actions ${kind}`}</button> }));

const page = (id, numero_page, statut) => ({ id, numero_page, statut, bulles: [{ count: 2 }] });
const hierarchy = (titre = 'Un') => [{ id: 1, numero: 1, titre: 'T1', chapitres: [
    { id: 10, numero: 1, titre, pages: [page(100, 1, 'completed'), page(101, 2, 'pending_review')] },
    { id: 11, numero: 2, titre: 'Deux', pages: [page(110, 1, 'not_started')] },
] }];
const openChapter = async (number) => fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^Chapitre ${number}`) }));

describe('AdminDataPage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        auth.session = { access_token: 'token', user: { id: 'admin' } };
        getAdminHierarchy.mockResolvedValue({ data: hierarchy() });
        fetchOriginalPageThumbnail.mockResolvedValue(new Blob(['x']));
        let next = 0;
        URL.createObjectURL = vi.fn(() => `blob:${++next}`);
        URL.revokeObjectURL = vi.fn();
    });

    it('offers a retry instead of an empty screen when loading fails', async () => {
        getAdminHierarchy.mockRejectedValueOnce(new Error('network'));
        render(<AdminDataPage />);
        expect(await screen.findByRole('alert')).toHaveTextContent('Les données n’ont pas pu être chargées.');
        fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
        expect(await screen.findByRole('button', { name: 'Tome 1' })).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('names the real page statuses, releases thumbnails and survives a token renewal', async () => {
        const { rerender } = render(<AdminDataPage />);
        fireEvent.click(await screen.findByRole('button', { name: 'Tome 1' }));
        await openChapter(1);
        expect(screen.getByText('Validée')).toBeInTheDocument();
        expect(screen.getByText('En attente de validation')).toBeInTheDocument();
        await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(2));
        auth.session = { access_token: 'renewed', user: { id: 'admin' } };
        rerender(<AdminDataPage />);
        await act(async () => {});
        expect(fetchOriginalPageThumbnail).toHaveBeenCalledTimes(2);
        await openChapter(2);
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:2');
    });

    it('ignores the late bubbles of the previous page', async () => {
        let resolveFirst;
        getAdminBubblesForPage
            .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
            .mockResolvedValueOnce({ data: [{ id: 2, texte_propose: 'Bulle de la page 2', statut: 'Validé' }] });
        render(<AdminDataPage />);
        fireEvent.click(await screen.findByRole('button', { name: 'Tome 1' }));
        await openChapter(1);
        fireEvent.click(screen.getByText('Page 1').closest('button'));
        fireEvent.click(screen.getByText('Page 2').closest('button'));
        expect(await screen.findByText('Bulle de la page 2')).toBeInTheDocument();
        await act(async () => resolveFirst({ data: [{ id: 1, texte_propose: 'Bulle de la page 1', statut: 'Validé' }] }));
        expect(screen.queryByText('Bulle de la page 1')).not.toBeInTheDocument();
    });

    it('keeps the selection after a rename', async () => {
        render(<AdminDataPage />);
        fireEvent.click(await screen.findByRole('button', { name: 'Tome 1' }));
        await openChapter(1);
        getAdminHierarchy.mockResolvedValue({ data: hierarchy('Nouveau titre') });
        fireEvent.click(screen.getByRole('button', { name: 'actions chapter' }));
        await waitFor(() => expect(screen.getByRole('button', { name: /^Chapitre 1/ })).toHaveAttribute('title', 'Nouveau titre'));
        expect(screen.getByRole('button', { name: /^Chapitre 1/ })).toHaveAttribute('aria-pressed', 'true');
    });
});
