import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTomeChapters, uploadTomePage } from '@/lib/adminApi';
import { getChapitres, getTomes } from '@/lib/api';
import { readTomeArchive, releaseThumbnails } from '@/lib/tomeArchive';
import { analyzeTomePages } from '@/lib/tomeImport';
import UploadTomePage from './page';

vi.mock('next/navigation', () => ({ useParams: () => ({ mangaSlug: 'one-piece' }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'admin' } }) }));
vi.mock('@/context/MangaContext', () => ({ useManga: () => ({ mangaSlug: 'one-piece' }) }));
vi.mock('@/lib/adminApi', () => ({ createTomeChapters: vi.fn(), uploadTomePage: vi.fn() }));
vi.mock('@/lib/api', () => ({ getChapitres: vi.fn(), getPages: vi.fn(), getTomes: vi.fn() }));
vi.mock('@/lib/geminiClient', () => ({ analyzeVolumeSummary: vi.fn() }));
vi.mock('@/lib/tomeArchive', () => ({ encodeTomePage: vi.fn(async (blob) => blob), readTomeArchive: vi.fn(), releaseThumbnails: vi.fn() }));
vi.mock('@/lib/tomeImport', async (importOriginal) => ({ ...await importOriginal(), analyzeTomePages: vi.fn() }));
vi.mock('./usePageTypeClassifier', () => ({ usePageTypeClassifier: () => vi.fn() }));
vi.mock('./TomeSelect', () => ({
    default: ({ value, onChange }) => <button type="button" onClick={() => onChange('9')}>{value ? `Tome ${value}` : 'Choisir le tome'}</button>,
}));

const page = (id, index, chapterId) => ({ id, index, chapterId, thumbUrl: `blob:${id}`, blob: new Blob([id], { type: 'image/avif' }) });
const pages = [page('p1', 0, 'a'), page('p2', 1, 'a'), page('p3', 2, 'b')];
const chapters = [{ id: 'a', numero: 1, titre: 'Un', colorIndex: 0 }, { id: 'b', numero: 2, titre: 'Deux', colorIndex: 1 }];

async function openArchive() {
    const view = render(<UploadTomePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Choisir le tome' }));
    fireEvent.change(screen.getByLabelText('Fichier source (.cbz / .zip)'), { target: { files: [new File(['zip'], 'tome.cbz')] } });
    await screen.findByRole('heading', { name: 'Pages (3)' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ajouter un chapitre' })).toBeEnabled());
    return view;
}
const importButton = () => screen.getByRole('button', { name: /^Importer \d+ pages$/ });

describe('UploadTomePage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        getTomes.mockResolvedValue({ data: [{ id: 9, numero: 9, titre: 'Neuf' }] });
        getChapitres.mockResolvedValue({ data: [] });
        readTomeArchive.mockResolvedValue(pages);
        analyzeTomePages.mockResolvedValue({ pages, chapters, removedPages: [], warning: '' });
        uploadTomePage.mockResolvedValue({ data: { url: 'stored' } });
        createTomeChapters.mockImplementation(async (_, [chapter]) => ({ data: { results: [{ numero: chapter.numero, pages: chapter.pages.length }] } }));
    });

    it('blocks duplicate chapter numbers before any upload', async () => {
        await openArchive();
        expect(importButton()).toBeEnabled();
        fireEvent.change(screen.getAllByLabelText('Numéro du chapitre')[1], { target: { value: '1' } });
        expect(screen.getAllByText('Le numéro 1 est utilisé plusieurs fois.').length).toBeGreaterThan(0);
        expect(importButton()).toBeDisabled();
    });

    it('checks the tome again at the last moment and sends nothing on a conflict', async () => {
        await openArchive();
        getChapitres.mockResolvedValue({ data: [{ id: 1, numero: 2, global_status: 'completed' }] });
        fireEvent.click(importButton());
        expect(await screen.findByRole('alert')).toHaveTextContent('Le chapitre 2 existe déjà dans ce tome. Rien n’a été envoyé');
        expect(uploadTomePage).not.toHaveBeenCalled();
        expect(importButton()).toBeDisabled();
    });

    it('never claims success for a failed chapter and retries only that one', async () => {
        await openArchive();
        createTomeChapters.mockRejectedValueOnce({ response: { status: 500, data: { error: 'Base indisponible.' } } });
        fireEvent.click(importButton());
        expect(await screen.findByRole('heading', { name: 'Import incomplet : 1 chapitre(s) importé(s) sur 2' })).toBeInTheDocument();
        expect(screen.queryByText('Import terminé')).not.toBeInTheDocument();
        expect(screen.getByText('Base indisponible.')).toBeInTheDocument();
        createTomeChapters.mockClear();
        fireEvent.click(screen.getByRole('button', { name: 'Réessayer 1 chapitre(s) en échec' }));
        expect(await screen.findByRole('heading', { name: 'Import terminé' })).toBeInTheDocument();
        expect(createTomeChapters).toHaveBeenCalledOnce();
        expect(createTomeChapters.mock.calls[0][1][0].numero).toBe(1);
        expect(uploadTomePage).toHaveBeenCalledTimes(3);
        expect(new Set(uploadTomePage.mock.calls.map(([form]) => form.get('import_id'))).size).toBe(1);
    });

    it('lets the remaining chapters be corrected without the imported ones', async () => {
        await openArchive();
        createTomeChapters.mockResolvedValueOnce({ data: { results: [{ numero: 1, error: 'Le chapitre 1 existe déjà.' }] } });
        fireEvent.click(importButton());
        fireEvent.click(await screen.findByRole('button', { name: 'Corriger les chapitres restants' }));
        expect(screen.getByRole('heading', { name: 'Pages (2)' })).toBeInTheDocument();
        expect(screen.getAllByLabelText('Numéro du chapitre')).toHaveLength(1);
        expect(importButton()).toBeDisabled();
        fireEvent.change(screen.getByLabelText('Numéro du chapitre'), { target: { value: '5' } });
        fireEvent.click(importButton());
        expect(await screen.findByRole('heading', { name: 'Import terminé' })).toBeInTheDocument();
        expect(createTomeChapters.mock.lastCall[1][0].numero).toBe(5);
    });

    it('ignores the Delete key in a field and can undo a deletion', async () => {
        await openArchive();
        fireEvent.click(screen.getByRole('button', { name: 'Page 2, chapitre 1' }));
        fireEvent.keyDown(screen.getByLabelText('Titre du chapitre 1'), { key: 'Delete' });
        expect(screen.getByRole('heading', { name: 'Pages (3)' })).toBeInTheDocument();
        fireEvent.keyDown(document.body, { key: 'Delete' });
        expect(screen.getByRole('heading', { name: 'Pages (2)' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Annuler la suppression (1)' }));
        expect(screen.getByRole('heading', { name: 'Pages (3)' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Page 2, chapitre 1' })).toBeInTheDocument();
    });

    it('lists automatically removed pages and puts one back', async () => {
        analyzeTomePages.mockResolvedValue({ pages: pages.slice(1), chapters, removedPages: [{ ...pages[0], chapterId: null, removalReason: 'annexe' }], warning: '' });
        render(<UploadTomePage />);
        fireEvent.click(await screen.findByRole('button', { name: 'Choisir le tome' }));
        fireEvent.change(screen.getByLabelText('Fichier source (.cbz / .zip)'), { target: { files: [new File(['zip'], 'tome.cbz')] } });
        const removed = (await screen.findByText('Pages retirées de l’import (1)')).closest('details');
        fireEvent.click(within(removed).getByText('Remettre'));
        expect(screen.getByRole('button', { name: 'Page 1, sans chapitre' })).toBeInTheDocument();
        expect(importButton()).toBeDisabled();
    });

    it('releases every thumbnail when the screen closes', async () => {
        const { unmount } = await openArchive();
        act(() => unmount());
        expect(releaseThumbnails).toHaveBeenLastCalledWith(pages);
    });
});
