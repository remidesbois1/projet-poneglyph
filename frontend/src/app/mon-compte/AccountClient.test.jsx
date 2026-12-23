import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '@/lib/apiClient';
import { AuthProvider } from '@/context/AuthContext';
import { supabase } from '@/lib/supabaseClient';
import AccountClient from './AccountClient';

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/apiClient', () => ({ default: { get: vi.fn(), delete: vi.fn() } }));
vi.mock('@/lib/supabaseClient', () => ({
    supabase: {
        auth: { getSession: vi.fn(), getUser: vi.fn(), signOut: vi.fn(), onAuthStateChange: vi.fn() },
        from: vi.fn(),
    },
}));

const USER = { id: 'nami-id', email: 'nami@test.fr' };
const PROFILE = { data: { role: 'User', username: 'nami' }, error: null };
const mangas = [{ slug: 'one-piece', titre: 'One Piece' }];

const openAccount = async () => {
    render(<AuthProvider><AccountClient mangas={mangas} /></AuthProvider>);
    await screen.findByText(USER.email);
};
const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));

describe('account page', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        sessionStorage.clear();
        supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 'token', user: USER } }, error: null });
        supabase.auth.getUser.mockResolvedValue({ data: { user: USER }, error: null });
        supabase.auth.signOut.mockResolvedValue({ error: null });
        supabase.auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
        const query = { select: () => query, eq: () => query, single: async () => PROFILE, maybeSingle: async () => PROFILE };
        supabase.from.mockReturnValue(query);
    });
    afterEach(() => vi.unstubAllGlobals());

    it('shows the identity and the way to the submissions', async () => {
        await openAccount();
        expect(await screen.findByText('nami')).toBeInTheDocument();
        expect(await screen.findByText('Contributeur')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'One Piece' })).toHaveAttribute('href', '/one-piece/my-submissions');
        expect(router.replace).not.toHaveBeenCalled();
    });

    it.each([['a visitor', false], ['a guest', true]])('sends %s to the login page and back', async (_name, guest) => {
        if (guest) localStorage.setItem('guest_mode', 'true');
        supabase.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
        render(<AuthProvider><AccountClient mangas={mangas} /></AuthProvider>);
        await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login?next=/mon-compte'));
        expect(screen.queryByRole('button', { name: 'Supprimer mon compte' })).not.toBeInTheDocument();
    });

    it('downloads the exported data, and explains a failure', async () => {
        const createObjectURL = vi.fn(() => 'blob:export');
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
        const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        apiClient.get.mockRejectedValueOnce({ response: { data: { error: 'L’export de vos données a échoué.' } } });
        await openAccount();
        click('Exporter mes données');
        expect(await screen.findByRole('alert')).toHaveTextContent('L’export de vos données a échoué.');
        expect(download).not.toHaveBeenCalled();

        apiClient.get.mockResolvedValueOnce({ data: { bubbles: [{ id: 1 }] } });
        click('Exporter mes données');
        await waitFor(() => expect(download).toHaveBeenCalledOnce());
        expect(apiClient.get).toHaveBeenLastCalledWith('/account/export');
        expect(createObjectURL.mock.calls[0][0].type).toBe('application/json');
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        download.mockRestore();
    });

    it('deletes only after the typed word and the password, then forgets the session and the AI keys', async () => {
        localStorage.setItem('google_api_key', 'key');
        sessionStorage.setItem('mistral_api_key', 'key');
        apiClient.delete.mockResolvedValue({ status: 204 });
        await openAccount();
        expect(screen.getByText(/sous le nom « Compte supprimé »/)).toBeInTheDocument();
        click('Supprimer mon compte');
        const submit = screen.getByRole('button', { name: 'Supprimer définitivement' });
        fill('Mot de passe', 'mandarine-42');
        fill('Écrivez SUPPRIMER pour confirmer', 'supprimer');
        expect(submit).toBeDisabled();
        fill('Écrivez SUPPRIMER pour confirmer', 'SUPPRIMER');
        fireEvent.click(submit);

        await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'));
        expect(apiClient.delete).toHaveBeenCalledWith('/account', { data: { confirmation: 'SUPPRIMER', password: 'mandarine-42' } });
        expect(supabase.auth.signOut).toHaveBeenCalledOnce();
        expect(localStorage.getItem('google_api_key')).toBeNull();
        expect(sessionStorage.getItem('mistral_api_key')).toBeNull();
        expect(router.replace).toHaveBeenCalledOnce();
    });

    it('keeps the session when the deletion is refused or its result unknown', async () => {
        localStorage.setItem('google_api_key', 'key');
        await openAccount();
        click('Supprimer mon compte');
        fill('Écrivez SUPPRIMER pour confirmer', 'SUPPRIMER');
        fill('Mot de passe', 'faux');
        apiClient.delete.mockRejectedValueOnce({ response: { status: 401, data: { code: 'INVALID_CREDENTIALS', error: 'Mot de passe incorrect.' } } });
        click('Supprimer définitivement');
        expect(await screen.findByRole('alert')).toHaveTextContent('Mot de passe incorrect.');

        apiClient.delete.mockRejectedValueOnce({ code: 'ERR_NETWORK', message: 'Network Error' });
        click('Supprimer définitivement');
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Rechargez la page'));
        expect(supabase.auth.signOut).not.toHaveBeenCalled();
        expect(localStorage.getItem('google_api_key')).toBe('key');
        expect(router.replace).not.toHaveBeenCalled();
    });
});
