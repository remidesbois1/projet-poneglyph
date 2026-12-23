import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabaseClient';
import LoginClient from './LoginClient';

const push = vi.hoisted(() => vi.fn());
const loginAsGuest = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams('next=/one-piece/moderation') }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ loginAsGuest }) }));
vi.mock('@/lib/supabaseClient', () => ({ supabase: { auth: { setSession: vi.fn() } } }));

const answer = (status, body) => ({ ok: status < 400, status, json: async () => body });
const submit = () => {
    render(<LoginClient />);
    fireEvent.change(screen.getByLabelText('Adresse e-mail'), { target: { value: 'nami@test.fr' } });
    fireEvent.change(screen.getByLabelText('Mot de passe'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Se connecter' }));
};

describe('login page', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('fetch', vi.fn());
        supabase.auth.setSession.mockResolvedValue({ error: null });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('opens the requested page once the session is stored', async () => {
        fetch.mockResolvedValue(answer(200, { session: { access_token: 'a' } }));
        submit();
        await waitFor(() => expect(push).toHaveBeenCalledWith('/one-piece/moderation'));
        expect(supabase.auth.setSession).toHaveBeenCalledWith({ access_token: 'a' });
    });

    it.each([
        ['wrong credentials', () => fetch.mockResolvedValue(answer(401, { error: 'Invalid login credentials' })), 'E-mail ou mot de passe incorrect.'],
        ['an unconfirmed address', () => fetch.mockResolvedValue(answer(401, { error: 'Email not confirmed' })), /pas encore confirmée/],
        ['too many attempts', () => fetch.mockResolvedValue(answer(429, {})), /Trop de tentatives/],
        ['a failing server', () => fetch.mockResolvedValue({ ok: false, status: 502, json: async () => { throw new SyntaxError('<html>'); } }), /momentanément indisponible/],
        ['no network', () => fetch.mockRejectedValue(new TypeError('Failed to fetch')), /serveur est injoignable/],
        ['a refused session', () => {
            fetch.mockResolvedValue(answer(200, { session: {} }));
            supabase.auth.setSession.mockResolvedValue({ error: new Error('bad') });
        }, /momentanément indisponible/],
    ])('explains %s in French and stays on the page', async (_, prepare, message) => {
        prepare();
        submit();
        expect(await screen.findByRole('alert')).toHaveTextContent(message);
        expect(push).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Se connecter' })).toBeEnabled();
    });

    it('says how to get an account, what a guest can do and where the legal pages are', () => {
        render(<LoginClient />);
        expect(screen.getByRole('link', { name: /GitHub/ })).toHaveAttribute('href', 'https://github.com/remidesbois1/projet-poneglyph/issues');
        expect(screen.getByRole('link', { name: 'Mot de passe oublié ?' })).toHaveAttribute('href', '/reinitialiser-mot-de-passe');
        expect(screen.getByRole('link', { name: 'Confidentialité' })).toHaveAttribute('href', '/confidentialite');
        expect(screen.getByText(/consulter les pages en version floutée/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Continuer en tant qu’invité' }));
        expect(loginAsGuest).toHaveBeenCalledTimes(1);
        // Not the moderation page, which would send a guest straight back.
        expect(push).toHaveBeenCalledWith('/one-piece/dashboard');
    });
});
