import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useParams, useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { DetectionProvider } from '@/context/DetectionContext';
import { WorkerProvider } from '@/context/WorkerContext';
import { createBubble, getBubblesForPage, getPageById, getPages, reorderBubbles, submitPageForReview, updateBubble, updatePageStatus } from '@/lib/api';
import { fetchOriginalPageImage } from '@/lib/pageImageClient';
import { getSupabaseSession } from '@/lib/supabaseSession';
import AnnotateClient from './AnnotateClient';

vi.mock('next/navigation', () => ({ useParams: vi.fn(), useSearchParams: vi.fn() }));
vi.mock('@/context/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('@/context/MangaContext', () => ({ useManga: () => ({ mangaSlug: 'one-piece', currentManga: { titre: 'One Piece' } }) }));
vi.mock('@/hooks/useAiModelConfig', () => ({ useAiModelConfig: () => ({}) }));
vi.mock('@/lib/pageImageClient', () => ({ fetchOriginalPageImage: vi.fn() }));
vi.mock('@/lib/supabaseSession', () => ({ getSupabaseSession: vi.fn() }));
vi.mock('@/lib/api', () => ({
    createBubble: vi.fn(), deleteBubble: vi.fn(), getBubblesForPage: vi.fn(), getMetadataSuggestions: vi.fn(), getPageById: vi.fn(),
    getPages: vi.fn(), reorderBubbles: vi.fn(), savePageDescription: vi.fn(), submitPageForReview: vi.fn(), updateBubble: vi.fn(), updatePageStatus: vi.fn(),
}));
vi.mock('@/components/AiAccessDialog', () => ({ default: () => null }));
vi.mock('@/components/AnnotateMetadataModal', () => ({ default: () => null }));
// Dragging needs a real layout: only the drop itself matters here.
vi.mock('@/components/SortableBubbleList', async () => {
    const { SortableBubbleItem } = await vi.importActual('@/components/SortableBubbleItem');
    return {
        default: ({ bubbles, onDragEnd, getItemProps }) => (
            <>
                <button type="button" disabled={getItemProps(bubbles[0]).disabled} onClick={() => onDragEnd({ active: { id: bubbles[0].id }, over: { id: bubbles[1].id } })}>Déposer la première en second</button>
                <ol>{bubbles.map((bubble, index) => <SortableBubbleItem key={bubble.id} bubble={bubble} index={index} {...getItemProps(bubble, index)} />)}</ol>
            </>
        ),
    };
});

const pageOne = { id: 1, id_chapitre: 10, numero_page: 1, statut: 'in_progress', url_image: '/api/pages/1/image', chapitres: { numero: 1, tomes: { numero: 1 } } };
const pageTwo = { ...pageOne, id: 2, numero_page: 2, statut: 'not_started' };
const makeBubble = (id, order, change = {}) => ({ id, order, x: 10, y: 10, w: 50, h: 40, texte_propose: `Bulle ${id}`, statut: 'Proposé', id_user_createur: 'user-1', ...change });
const refused = (error) => Object.assign(new Error(error), { response: { status: 400, data: { error } } });

function signIn(role, token = 'token-1') {
    useAuth.mockReturnValue({ user: { id: 'user-1' }, session: { access_token: token, user: { id: 'user-1' } }, isGuest: role === 'Guest', role });
}
const tree = () => <WorkerProvider><DetectionProvider><AnnotateClient /></DetectionProvider></WorkerProvider>;
async function openEditor() {
    const view = render(tree());
    const image = await screen.findByAltText('Page 1');
    Object.defineProperties(image, { naturalWidth: { value: 800 }, naturalHeight: { value: 1200 } });
    image.getBoundingClientRect = () => ({ width: 400, height: 600 });
    fireEvent.load(image);
    await screen.findByRole('complementary', { name: 'Bulles de la page' });
    return view;
}
const textField = () => screen.getByRole('textbox', { name: 'Texte de la bulle' });
const typeText = (value) => fireEvent.change(textField(), { target: { value } });
const bubbleList = () => screen.getByRole('complementary', { name: 'Bulles de la page' });
const shownTexts = () => within(bubbleList()).queryAllByRole('listitem').map(item => item.querySelector('[title]').title);
async function addBubble(text) {
    fireEvent.click(await screen.findByRole('button', { name: 'Ajouter une zone' }));
    typeText(text);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Valider' })));
}
const submitButton = () => screen.getByRole('button', { name: 'Envoyer en validation' });

describe('annotation editor', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        localStorage.clear();
        window.history.replaceState({}, '', '/one-piece/annotate/1');
        URL.createObjectURL = vi.fn(() => 'blob:page');
        URL.revokeObjectURL = vi.fn();
        Element.prototype.scrollIntoView = vi.fn();
        useParams.mockReturnValue({ pageId: '1' });
        useSearchParams.mockReturnValue(new URLSearchParams());
        signIn('Admin');
        getSupabaseSession.mockResolvedValue({ access_token: 'fresh-token' });
        fetchOriginalPageImage.mockResolvedValue(new Blob(['image']));
        getPageById.mockImplementation(async id => ({ data: String(id) === '2' ? pageTwo : pageOne }));
        getBubblesForPage.mockResolvedValue({ data: [] });
        getPages.mockResolvedValue({ data: [pageOne, pageTwo] });
    });
    afterEach(() => { vi.restoreAllMocks(); });

    describe('loading', () => {
        it('announces the page load, then recovers from a failed one', async () => {
            getPageById.mockRejectedValueOnce(new Error('Métadonnées indisponibles'));
            render(tree());
            expect(screen.getByRole('status')).toHaveTextContent('Chargement de la page');
            expect(await screen.findByRole('alert')).toHaveTextContent('Métadonnées indisponibles');
            fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
            expect(await screen.findByAltText('Page 1')).toBeInTheDocument();
        });

        it('retries a failed private image without reloading the route', async () => {
            fetchOriginalPageImage.mockRejectedValueOnce(new Error('Image sécurisée indisponible'));
            render(tree());
            expect(await screen.findByRole('alert')).toHaveTextContent('Image sécurisée indisponible');
            fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
            expect(await screen.findByAltText('Page 1')).toBeInTheDocument();
        });

        it('disables editing while the bubbles are unknown', async () => {
            getBubblesForPage.mockRejectedValueOnce(new Error('Bulles indisponibles'));
            await openEditor();
            expect(await screen.findByRole('alert')).toHaveTextContent('Bulles indisponibles');
            expect(screen.queryByRole('button', { name: 'Ajouter une zone' })).not.toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
            expect(await screen.findByRole('button', { name: 'Ajouter une zone' })).toBeInTheDocument();
        });

        it('downloads no model by itself', async () => {
            const Worker = vi.fn();
            vi.stubGlobal('Worker', Worker);
            await openEditor();
            expect(Worker).not.toHaveBeenCalled();
            vi.unstubAllGlobals();
        });
    });

    it('keeps the typed text and the image when the session token is renewed', async () => {
        const view = await openEditor();
        fireEvent.click(await screen.findByRole('button', { name: 'Ajouter une zone' }));
        typeText('Une longue transcription en cours');
        await waitFor(() => expect(fetchOriginalPageImage).toHaveBeenCalledTimes(2));
        const image = screen.getByAltText('Page 1');

        signIn('Admin', 'token-2');
        await act(async () => view.rerender(tree()));
        expect(textField()).toHaveValue('Une longue transcription en cours');
        expect(screen.getByAltText('Page 1')).toBe(image);
        expect(fetchOriginalPageImage).toHaveBeenCalledTimes(2);
        expect(fetchOriginalPageImage).toHaveBeenCalledWith('1', 'fresh-token', { expectedUserId: 'user-1' });
    });

    describe('saving', () => {
        it('shows an unsaved bubble, blocks sending the page, and unblocks after a retry', async () => {
            createBubble.mockRejectedValueOnce(refused('Zone hors de la page.'));
            await openEditor();
            await addBubble('Bonjour');
            const alert = within(bubbleList()).getByRole('alert');
            expect(alert).toHaveTextContent('Non enregistrée');
            expect(alert).toHaveTextContent('Zone hors de la page.');
            expect(shownTexts()).toEqual(['Bonjour']);
            expect(submitButton()).toBeDisabled();
            expect(screen.getByText(/1 bulle non enregistrée/)).toBeInTheDocument();

            createBubble.mockResolvedValueOnce({ data: makeBubble(12, 1, { texte_propose: 'Bonjour' }) });
            await act(async () => fireEvent.click(within(alert).getByRole('button', { name: 'Réessayer' })));
            expect(within(bubbleList()).queryByRole('alert')).not.toBeInTheDocument();
            expect(submitButton()).toBeEnabled();
        });

        it('blocks sending the page while a bubble is being written', async () => {
            let answer;
            createBubble.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
            await openEditor();
            await addBubble('Bonjour');
            expect(within(bubbleList()).getByText('Enregistrement…')).toBeInTheDocument();
            expect(submitButton()).toBeDisabled();
            await act(async () => answer({ data: makeBubble(12, 1) }));
            expect(submitButton()).toBeEnabled();
        });

        it('restores the saved text of a refused correction and reopens what was typed', async () => {
            getBubblesForPage.mockResolvedValue({ data: [makeBubble(11, 1)] });
            updateBubble.mockRejectedValue(refused('Bulle verrouillée.'));
            await openEditor();
            fireEvent.click(await screen.findByRole('button', { name: 'Modifier la bulle 1' }));
            typeText('Texte corrigé');
            await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Mettre à jour' })));
            expect(shownTexts()).toEqual(['Bulle 11']);
            expect(within(bubbleList()).getByRole('alert')).toHaveTextContent('Texte corrigé');
            fireEvent.click(screen.getByRole('button', { name: 'Modifier la bulle 1' }));
            expect(textField()).toHaveValue('Texte corrigé');
        });

        it('keeps a failed bubble on its own page and leads back to it', async () => {
            createBubble.mockRejectedValue(refused('Refusée.'));
            await openEditor();
            await addBubble('Page un');
            fireEvent.click(await screen.findAllByRole('button', { name: 'Page suivante' }).then(([button]) => button));
            await screen.findByAltText('Page 2');
            await waitFor(() => expect(shownTexts()).toEqual([]));
            fireEvent.click(screen.getByRole('button', { name: 'Ouvrir la page 1' }));
            await screen.findByAltText('Page 1');
            expect(shownTexts()).toEqual(['Page un']);
        });

        it('persists a new order once and restores the server order if it is refused', async () => {
            getBubblesForPage.mockResolvedValue({ data: [makeBubble(11, 1), makeBubble(12, 2)] });
            reorderBubbles.mockResolvedValueOnce({}).mockRejectedValueOnce(refused('La page a changé.'));
            await openEditor();
            const drop = () => act(async () => fireEvent.click(screen.getByRole('button', { name: 'Déposer la première en second' })));
            await screen.findByText('Bulle 11');
            await drop();
            expect(reorderBubbles).toHaveBeenCalledExactlyOnceWith('1', [{ id: 12, order: 1 }, { id: 11, order: 2 }]);
            expect(shownTexts()).toEqual(['Bulle 12', 'Bulle 11']);
            await drop();
            await waitFor(() => expect(shownTexts()).toEqual(['Bulle 11', 'Bulle 12']));
        });

        it('sends the page and shows its new status', async () => {
            submitPageForReview.mockResolvedValue({ data: { ...pageOne, statut: 'pending_review' } });
            await openEditor();
            await waitFor(() => expect(submitButton()).toBeEnabled());
            fireEvent.click(submitButton());
            await act(async () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Envoyer' })));
            expect(submitPageForReview).toHaveBeenCalledWith('1');
            expect(screen.getByRole('button', { name: 'En attente de validation' })).toBeDisabled();
        });
    });

    describe('leaving unsaved work', () => {
        it('asks before changing page, closing the editor or reloading', async () => {
            const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
            await openEditor();
            fireEvent.click(await screen.findByRole('button', { name: 'Ajouter une zone' }));
            typeText('Saisie en cours');

            fireEvent.click(screen.getAllByRole('button', { name: 'Page suivante' })[0]);
            fireEvent.keyDown(window, { key: 'Escape' });
            expect(confirm).toHaveBeenCalledTimes(2);
            expect(textField()).toHaveValue('Saisie en cours');
            const unload = new Event('beforeunload', { cancelable: true });
            window.dispatchEvent(unload);
            expect(unload.defaultPrevented).toBe(true);

            confirm.mockReturnValue(true);
            fireEvent.keyDown(window, { key: 'Escape' });
            expect(screen.queryByRole('textbox', { name: 'Texte de la bulle' })).not.toBeInTheDocument();
        });

        it('stays on the page when Back is refused', async () => {
            const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
            await openEditor();
            fireEvent.click(await screen.findByRole('button', { name: 'Ajouter une zone' }));
            typeText('Saisie en cours');
            const router = vi.fn();
            window.addEventListener('popstate', router);
            window.history.replaceState({}, '', '/one-piece/dashboard');
            act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
            window.removeEventListener('popstate', router);
            expect(confirm).toHaveBeenCalledOnce();
            expect(router).not.toHaveBeenCalled();
            expect(window.location.pathname).toBe('/one-piece/annotate/1');
            expect(textField()).toHaveValue('Saisie en cours');
        });
    });

    describe('contributor account', () => {
        beforeEach(() => {
            signIn('User');
            getBubblesForPage.mockResolvedValue({ data: [makeBubble(11, 1), makeBubble(12, 2, { id_user_createur: 'other' })] });
        });

        it('proposes bubbles and manages only its own, knowing they will be reviewed', async () => {
            createBubble.mockResolvedValue({ data: makeBubble(13, 3, { texte_propose: 'Ma proposition' }) });
            await openEditor();
            expect(screen.getByText(/Vos propositions seront relues/)).toBeInTheDocument();
            await addBubble('Ma proposition');
            expect(createBubble).toHaveBeenCalledWith(expect.objectContaining({ id_page: '1', texte_propose: 'Ma proposition' }));
            expect(shownTexts()).toEqual(['Bulle 11', 'Bulle 12', 'Ma proposition']);
            const names = within(bubbleList()).getAllByRole('button', { name: /^(Modifier|Supprimer)/ }).map(button => button.getAttribute('aria-label'));
            expect(names).toEqual(['Modifier la bulle 1', 'Supprimer la bulle 1', 'Modifier la bulle 3', 'Supprimer la bulle 3']);
            expect(screen.queryByRole('button', { name: /validation/ })).not.toBeInTheDocument();
        });

        it('says when a page no longer accepts proposals', async () => {
            getPageById.mockResolvedValue({ data: { ...pageOne, statut: 'completed' } });
            await openEditor();
            expect(screen.getByText(/n’accepte plus de propositions/)).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'Ajouter une zone' })).not.toBeInTheDocument();
        });
    });

    it('updates only the targeted page when its status answer arrives after a page change', async () => {
        let answer;
        updatePageStatus.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
        await openEditor();
        fireEvent.keyDown(screen.getByRole('combobox', { name: 'État de la page' }), { key: 'Enter' });
        fireEvent.click(await screen.findByRole('option', { name: 'Validée' }));
        expect(updatePageStatus).toHaveBeenCalledWith('1', 'completed');
        fireEvent.click(screen.getAllByRole('button', { name: 'Page suivante' })[0]);
        await screen.findByAltText('Page 2');
        await act(async () => answer({ data: { ...pageOne, statut: 'completed' } }));
        expect(screen.getByRole('combobox', { name: 'État de la page' })).toHaveTextContent('Non commencée');
        fireEvent.click(screen.getAllByRole('button', { name: 'Page précédente' })[0]);
        await screen.findByAltText('Page 1');
        expect(screen.getByRole('combobox', { name: 'État de la page' })).toHaveTextContent('Validée');
    });
});
