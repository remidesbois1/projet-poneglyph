import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getRefusedPages } from '@/lib/adminApi';
import { getMySubmissions } from '@/lib/api';
import AuthenticatedGate from '../AuthenticatedGate';
import Page from './page';

const auth = vi.hoisted(() => ({ value: null }));
const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ usePathname: () => '/one-piece/my-submissions', useRouter: () => ({ push }) }));
vi.mock('@/context/AuthContext', async (importOriginal) => ({ ...await importOriginal(), useAuth: () => auth.value }));
vi.mock('@/context/MangaContext', () => ({ useManga: () => ({ mangaSlug: 'one-piece', currentManga: { titre: 'One Piece' } }) }));
vi.mock('@/lib/server/mangas', () => ({ getEnabledManga: vi.fn() }));
vi.mock('@/lib/api', () => ({ createBubble: vi.fn(), getMySubmissions: vi.fn() }));
vi.mock('@/lib/adminApi', () => ({ getRefusedPages: vi.fn() }));

const visit = () => render(<AuthenticatedGate><Page /></AuthenticatedGate>);

describe('/my-submissions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.history.replaceState(null, '', '/one-piece/my-submissions');
        getRefusedPages.mockResolvedValue({ data: [] });
        getMySubmissions.mockResolvedValue({ data: { totalCount: 1, results: [{
            id: 1, texte_propose: 'Ma bulle', statut: 'Rejeté', commentaire_moderation: 'Faute de frappe.', created_at: '2026-10-01T12:00:00Z',
            x: 1, y: 2, w: 3, h: 4, order: 1,
            pages: { id: 42, numero_page: 3, statut: 'in_progress', chapitres: { numero: 1, tomes: { numero: 1, mangas: { titre: 'One Piece', slug: 'one-piece' } } } },
        }] } });
    });

    it.each(['User', 'Modo', 'Admin'])('shows a %s their own proposals, refusal reasons and corrections', async (role) => {
        auth.value = { authStatus: 'authenticated', role, isGuest: false, session: { access_token: 'token', user: { id: 'me' } } };
        visit();
        expect(await screen.findByText('Ma bulle')).toBeInTheDocument();
        expect(screen.getByText('Faute de frappe.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Corriger et reproposer' })).toBeInTheDocument();
        expect(getMySubmissions).toHaveBeenCalledWith(1, 15, 'one-piece');
        expect(push).not.toHaveBeenCalled();
    });

    it.each(['guest', 'unauthenticated'])('sends a visitor (%s) to the login page and back here afterwards', async (authStatus) => {
        auth.value = { authStatus, role: null, isGuest: authStatus === 'guest', session: null };
        visit();
        await waitFor(() => expect(push).toHaveBeenCalledWith('/login?next=%2Fone-piece%2Fmy-submissions'));
        expect(screen.queryByRole('heading', { name: 'Mes soumissions' })).not.toBeInTheDocument();
        expect(getMySubmissions).not.toHaveBeenCalled();
    });
});
