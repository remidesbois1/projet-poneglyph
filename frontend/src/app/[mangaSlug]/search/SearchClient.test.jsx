import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
    searchBubbles: vi.fn(),
    searchF2llmLocal: vi.fn(),
    searchOcrPageMatch: vi.fn(),
    getMetadataSuggestions: vi.fn(),
    getTomes: vi.fn(),
}));
vi.mock('@/lib/api', () => api);
vi.mock('@/lib/f2llmBrowserEmbedding', () => ({ generateF2llmBrowserQueryEmbedding: vi.fn() }));
const models = vi.hoisted(() => ({ detectBubbles: vi.fn(), loadDetectionModel: vi.fn(), loadModel: vi.fn(), runOcr: vi.fn() }));
vi.mock('@/context/DetectionContext', () => ({ useDetection: () => models }));
vi.mock('@/context/WorkerContext', () => ({ useWorker: () => models }));
const address = vi.hoisted(() => ({ search: '' }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(address.search) }));
const manga = vi.hoisted(() => ({ current: null }));
vi.mock('@/context/MangaContext', () => ({ useManga: () => manga.current }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
vi.mock('@/components/SearchPageImage', () => ({
    // eslint-disable-next-line @next/next/no-img-element
    default: ({ alt }) => <img alt={alt} />,
}));
import SearchClient from './SearchClient';

const open = (search = '') => { address.search = search; window.history.replaceState(null, '', `/one-piece/search?${search}`); return render(<SearchClient />); };

const found = (results, totalCount = results.length) => ({ data: { results, totalCount } });
const bubble = { type: 'bubble', id: 99, page_id: 271, url_image: '/api/pages/271/image', coords: { x: 1, y: 2, w: 30, h: 40 }, content: 'Hé, Luffy !', context: 'Tome 1 - Chap. 1 - Page 3' };
const field = () => screen.getByRole('textbox');
const type = value => fireEvent.change(field(), { target: { value } });
const pause = ms => act(() => new Promise(resolve => setTimeout(resolve, ms)));

describe('search page states', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        sessionStorage.clear();
        address.search = '';
        window.history.replaceState(null, '', '/one-piece/search');
        manga.current = { mangaSlug: 'one-piece' };
        // jsdom has no matchMedia; asking for reduced motion also keeps the decorative glyph timers out of the tests.
        window.matchMedia = vi.fn(() => ({ matches: true }));
        api.getMetadataSuggestions.mockResolvedValue({ data: { characters: [], arcs: [] } });
        api.getTomes.mockResolvedValue({ data: [] });
        api.searchBubbles.mockResolvedValue(found([]));
    });

    it('opens on the title, the three modes and an empty field, with nothing announced yet', () => {
        open();
        expect(screen.getByRole('heading', { level: 1, name: 'Voix de Toute Chose' })).toHaveClass('poneglyph-title');
        expect(screen.getAllByRole('radio').map(radio => radio.textContent)).toEqual(['Textuel', 'Sémantique', 'Visuelle']);
        expect(screen.getByRole('radio', { name: 'Textuel' })).toBeChecked();
        expect(field()).toHaveValue('');
        expect(screen.queryByText('Zone inconnue')).not.toBeInTheDocument();
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('shows a keyword search as running from the first keystroke, and the empty archive only once it has answered', async () => {
        let answer;
        api.searchBubbles.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
        open();

        type('zz');
        expect(screen.getByRole('status', { name: 'Recherche en cours' })).toBeInTheDocument();
        expect(screen.queryByText('Zone inconnue')).not.toBeInTheDocument();

        await waitFor(() => expect(api.searchBubbles).toHaveBeenCalledTimes(1));
        expect(api.searchBubbles.mock.calls[0].slice(0, 4)).toEqual(['zz', 1, 24, 'keyword']);
        expect(screen.queryByText('Zone inconnue')).not.toBeInTheDocument();

        await act(async () => answer(found([])));
        expect(screen.getByText('Zone inconnue')).toBeInTheDocument();
        expect(screen.getByText(/Aucune occurrence de «\s*zz\s*»/)).toBeInTheDocument();
    });

    it('labels results with the term they answer and dims them while the field moves on', async () => {
        api.searchBubbles.mockResolvedValueOnce(found([bubble], 130));
        open('q=luffy');

        expect(await screen.findByRole('link')).toHaveAttribute('href', '/one-piece/annotate/271?from=search');
        expect(screen.getByRole('status')).toHaveTextContent(/130\s*bulles pour «\s*luffy\s*»/);
        expect(screen.getByRole('region', { name: 'Résultats' })).toHaveAttribute('aria-busy', 'false');

        type('luffy et zoro');
        expect(screen.getByRole('status')).toHaveTextContent(/bulles pour «\s*luffy\s*»/);
        expect(screen.getByRole('region', { name: 'Résultats' })).toHaveAttribute('aria-busy', 'true');
    });

    it('waits for Enter in semantic mode instead of announcing an empty archive while typing', async () => {
        open();
        fireEvent.click(screen.getByRole('radio', { name: 'Sémantique' }));
        type('zoro contre mihawk');
        await pause(500);

        expect(api.searchBubbles).not.toHaveBeenCalled();
        expect(screen.queryByText('Zone inconnue')).not.toBeInTheDocument();
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'le combat entre Zoro et Mihawk' })).toBeInTheDocument();

        fireEvent.keyDown(field(), { key: 'Enter' });
        await waitFor(() => expect(api.searchBubbles).toHaveBeenCalledTimes(1));
        expect(api.searchBubbles.mock.calls[0].slice(0, 4)).toEqual(['zoro contre mihawk', 1, 24, 'semantic']);
        expect(await screen.findByText('Zone inconnue')).toBeInTheDocument();
    });

    it('reports a failed search rather than an empty archive, and retries it', async () => {
        api.searchBubbles.mockRejectedValueOnce({ response: { data: { error: 'Erreur moteur de recherche' } } });
        vi.spyOn(console, 'error').mockImplementation(() => {});
        open('q=luffy');

        expect(await screen.findByRole('alert')).toHaveTextContent('Erreur moteur de recherche');
        expect(screen.queryByText('Zone inconnue')).not.toBeInTheDocument();

        api.searchBubbles.mockResolvedValueOnce(found([bubble]));
        fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
        expect(await screen.findByRole('link')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('runs the same query in semantic mode from the empty state', async () => {
        open('q=rencontre+avec+zoro');
        fireEvent.click(await screen.findByRole('button', { name: 'Rechercher par concept' }));

        await waitFor(() => expect(api.searchBubbles).toHaveBeenCalledTimes(2));
        expect(api.searchBubbles.mock.calls[1].slice(0, 4)).toEqual(['rencontre avec zoro', 1, 24, 'semantic']);
        expect(screen.getByRole('radio', { name: 'Sémantique' })).toBeChecked();
    });

    it('searches an example scene as soon as it is picked', async () => {
        open();
        fireEvent.click(screen.getByRole('radio', { name: 'Sémantique' }));
        fireEvent.click(screen.getByRole('button', { name: 'le combat entre Zoro et Mihawk' }));

        expect(field()).toHaveValue('le combat entre Zoro et Mihawk');
        await waitFor(() => expect(api.searchBubbles).toHaveBeenCalledTimes(1));
        expect(api.searchBubbles.mock.calls[0].slice(0, 4)).toEqual(['le combat entre Zoro et Mihawk', 1, 24, 'semantic']);
    });

    it('filters by tome from the filters panel and shows the active filter as a removable chip', async () => {
        sessionStorage.setItem('search_state_one-piece', JSON.stringify({ query: 'luffy', searchMode: 'keyword', selectedTome: '3', results: [], totalCount: 0 }));
        open();

        await waitFor(() => expect(api.searchBubbles).toHaveBeenCalledTimes(1));
        expect(api.searchBubbles.mock.calls[0][4]).toEqual({ characters: [], arc: '', tome: '3' });

        fireEvent.click(screen.getByRole('button', { name: 'Retirer le filtre tome 3' }));
        await waitFor(() => expect(api.searchBubbles).toHaveBeenCalledTimes(2));
        expect(api.searchBubbles.mock.calls[1][4]).toEqual({ characters: [], arc: '', tome: '' });
        expect(screen.queryByRole('button', { name: 'Retirer le filtre tome 3' })).not.toBeInTheDocument();
    });

    it('keeps the running search in the address, so the page can be shared', async () => {
        open();
        type('luffy');
        await waitFor(() => expect(window.location.search).toBe('?q=luffy'));

        fireEvent.click(screen.getByRole('radio', { name: 'Sémantique' }));
        expect(window.location.search).toBe('?mode=semantic');
        type('zoro contre mihawk');
        await pause(500);
        expect(window.location.search).toBe('?mode=semantic');
        fireEvent.keyDown(field(), { key: 'Enter' });
        await waitFor(() => expect(window.location.search).toBe('?q=zoro+contre+mihawk&mode=semantic'));
    });

    it('opens a shared address on the same mode, tome and text', async () => {
        open('q=zoro&mode=semantic&tome=3');
        await waitFor(() => expect(api.searchBubbles).toHaveBeenCalledTimes(1));
        expect(api.searchBubbles.mock.calls[0].slice(0, 5)).toEqual(['zoro', 1, 24, 'semantic', { characters: [], arc: '', tome: '3' }]);
        expect(screen.getByRole('radio', { name: 'Sémantique' })).toBeChecked();
        expect(screen.getByRole('button', { name: 'Retirer le filtre tome 3' })).toBeInTheDocument();
    });

    it('loads the next semantic page, and says when one engine is missing', async () => {
        const page = id => ({ type: 'semantic', id: `page-${id}`, page_id: id, context: `Tome 1 - Chap. 1 - Page ${id}`, similarity: 0.8 });
        api.searchBubbles.mockResolvedValueOnce({ data: { results: [page(1)], totalCount: 2, partial: true } });
        open('q=zoro&mode=semantic');
        expect(await screen.findByText(/des pages peuvent manquer/)).toBeInTheDocument();

        api.searchBubbles.mockResolvedValueOnce(found([page(2)], 2));
        fireEvent.click(screen.getByRole('button', { name: /Déchiffrer la suite/ }));
        await waitFor(() => expect(screen.getAllByRole('link', { name: /Tome 1/ })).toHaveLength(2));
        expect(api.searchBubbles.mock.calls[1].slice(0, 2)).toEqual(['zoro', 2]);
        expect(screen.queryByRole('button', { name: /Déchiffrer la suite/ })).not.toBeInTheDocument();
        expect(screen.queryByText(/des pages peuvent manquer/)).not.toBeInTheDocument();
    });

    it('asks a semantic search again when a filter changes', async () => {
        open('q=zoro&mode=semantic&tome=3');
        await waitFor(() => expect(api.searchBubbles).toHaveBeenCalledTimes(1));
        fireEvent.click(screen.getByRole('button', { name: 'Retirer le filtre tome 3' }));
        await waitFor(() => expect(api.searchBubbles).toHaveBeenCalledTimes(2));
        expect(api.searchBubbles.mock.calls[1].slice(0, 5)).toEqual(['zoro', 1, 24, 'semantic', { characters: [], arc: '', tome: '' }]);
    });

    describe('coming back to a search of this tab', () => {
        const saved = { query: 'zoro', submittedTerm: 'zoro', settledTerm: 'zoro', searchMode: 'semantic', selectedTome: 'all', results: [{ ...bubble, content: 'Résultat gardé' }], totalCount: 1 };
        beforeEach(() => sessionStorage.setItem('search_state_one-piece', JSON.stringify(saved)));

        it('restores the answer instead of paying for it twice', async () => {
            open('q=zoro&mode=semantic');
            expect(screen.getByText(/Résultat gardé/)).toBeInTheDocument();
            await pause(500);
            expect(api.searchBubbles).not.toHaveBeenCalled();
        });

        it('ignores it when the address asks for something else', async () => {
            open('q=nami&mode=semantic');
            expect(screen.queryByText(/Résultat gardé/)).not.toBeInTheDocument();
            await waitFor(() => expect(api.searchBubbles).toHaveBeenCalledTimes(1));
            expect(api.searchBubbles.mock.calls[0][0]).toBe('nami');
        });

        it('hydrates the server HTML without a mismatch before restoring it', async () => {
            address.search = 'q=zoro&mode=semantic';
            const container = document.body.appendChild(document.createElement('div'));
            const stored = sessionStorage.getItem('search_state_one-piece');
            container.innerHTML = renderToString(<SearchClient />);
            sessionStorage.setItem('search_state_one-piece', stored);
            const onRecoverableError = vi.fn();
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

            let root;
            await act(async () => { root = hydrateRoot(container, <SearchClient />, { onRecoverableError }); });
            expect(container).toHaveTextContent('Résultat gardé');
            expect(onRecoverableError).not.toHaveBeenCalled();
            expect(consoleError).not.toHaveBeenCalled();
            expect(api.searchBubbles).not.toHaveBeenCalled();
            await act(async () => root.unmount());
            container.remove();
        });
    });

    it.each([
        [{ response: { status: 429, data: 'Too many requests' } }, /Trop de recherches/],
        [{ code: 'ERR_NETWORK', message: 'Network Error' }, /serveur est injoignable/],
        [{ response: { status: 502, data: '<html>' } }, /momentanément indisponible/],
    ])('names the cause of a failure in French', async (failure, message) => {
        api.searchBubbles.mockRejectedValueOnce(failure);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        open('q=luffy');
        expect(await screen.findByRole('alert')).toHaveTextContent(message);
    });

    it('says where a semantic query goes, and hides the local search until it is enabled', () => {
        open('mode=semantic');
        expect(screen.getByRole('link', { name: /Voyage AI et Google/ })).toHaveAttribute('href', '/confidentialite');
        expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    });

    describe('image search', () => {
        const scan = () => {
            const image = new File(['x'], 'page.png', { type: 'image/png' });
            fireEvent.drop(window, { dataTransfer: { types: ['Files'], files: [image] } });
            fireEvent.click(screen.getByRole('button', { name: 'Scanner l’image' }));
        };
        beforeEach(() => {
            URL.createObjectURL = vi.fn(() => 'blob:page');
            URL.revokeObjectURL = vi.fn();
        });
        afterEach(() => { delete URL.createObjectURL; delete URL.revokeObjectURL; });

        it('announces the size of the models before the first scan', () => {
            open('mode=ocr');
            expect(screen.getByText(/modèles de \d+ Mo et 6 Mo/)).toBeInTheDocument();
        });

        it('shows why the detector did not load and starts over on demand', async () => {
            models.loadDetectionModel.mockRejectedValueOnce(new Error('HTTP 503'));
            open('mode=ocr');
            scan();
            expect(await screen.findByRole('alert')).toHaveTextContent('Le chargement a échoué (détecteur de bulles) : HTTP 503');

            models.loadDetectionModel.mockResolvedValueOnce();
            models.detectBubbles.mockResolvedValueOnce([]);
            fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
            expect(await screen.findByRole('alert')).toHaveTextContent('Aucune bulle détectée');
        });

        it('stops waiting for a model when the scan is cancelled', async () => {
            models.loadDetectionModel.mockReturnValueOnce(new Promise(() => {}));
            open('mode=ocr');
            scan();
            fireEvent.click(await screen.findByRole('button', { name: 'Annuler' }));
            expect(screen.queryByText('Lecture de votre image')).not.toBeInTheDocument();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });
    });
});

describe('local search, when enabled', () => {
    afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

    it('shows its size and the real cause of a failure', async () => {
        vi.stubEnv('NEXT_PUBLIC_F2LLM_SEARCH_ENABLED', 'true');
        vi.resetModules();
        const { default: LocalSearchClient } = await import('./SearchClient');
        const { generateF2llmBrowserQueryEmbedding } = await import('@/lib/f2llmBrowserEmbedding');
        generateF2llmBrowserQueryEmbedding.mockRejectedValueOnce(new Error('tokenizer.json introuvable (404)'));
        vi.spyOn(console, 'error').mockImplementation(() => {});
        address.search = 'mode=semantic';
        render(<LocalSearchClient />);

        expect(screen.getByText(/637 Mo/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('switch'));
        expect(screen.queryByRole('link', { name: /Voyage AI/ })).not.toBeInTheDocument();
        type('zoro');
        fireEvent.keyDown(field(), { key: 'Enter' });
        expect(await screen.findByRole('alert')).toHaveTextContent('Le calcul local a échoué : tokenizer.json introuvable (404)');
    });
});
