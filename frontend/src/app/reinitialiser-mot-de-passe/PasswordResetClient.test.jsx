import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '@/lib/supabaseClient';
import PasswordResetClient from './PasswordResetClient';

const push = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ current: null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth.current }));
vi.mock('@/lib/supabaseClient', () => ({ supabase: { auth: { resetPasswordForEmail: vi.fn(), updateUser: vi.fn() } } }));

const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('password reset', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.location.hash = '';
        auth.current = { user: undefined, loading: false };
        supabase.auth.resetPasswordForEmail.mockResolvedValue({ error: null });
        supabase.auth.updateUser.mockResolvedValue({ error: null });
    });

    it('sends the link back to this page and never says whether the account exists', async () => {
        render(<PasswordResetClient />);
        fill('Adresse e-mail du compte', 'nami@test.fr');
        fireEvent.click(screen.getByRole('button', { name: 'Recevoir le lien' }));
        expect(await screen.findByRole('status')).toHaveTextContent('Si un compte existe pour nami@test.fr');
        expect(supabase.auth.resetPasswordForEmail).toHaveBeenCalledWith('nami@test.fr', { redirectTo: `${window.location.origin}/reinitialiser-mot-de-passe` });
    });

    it('explains an expired link and a refused request', async () => {
        window.location.hash = '#error=access_denied&error_code=otp_expired';
        supabase.auth.resetPasswordForEmail.mockResolvedValue({ error: { status: 429 } });
        render(<PasswordResetClient />);
        expect(screen.getByRole('alert')).toHaveTextContent('Ce lien a expiré');
        fill('Adresse e-mail du compte', 'nami@test.fr');
        fireEvent.click(screen.getByRole('button', { name: 'Recevoir le lien' }));
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Trop de demandes'));
    });

    it('checks the new password before saving it', async () => {
        auth.current = { user: { email: 'nami@test.fr' }, loading: false };
        render(<PasswordResetClient />);
        const save = () => fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));

        fill('Nouveau mot de passe', 'court');
        fill('Confirmez le mot de passe', 'court');
        save();
        expect(screen.getByRole('alert')).toHaveTextContent('au moins 8 caractères');
        fill('Nouveau mot de passe', 'mandarine-42');
        save();
        expect(screen.getByRole('alert')).toHaveTextContent('différents');
        expect(supabase.auth.updateUser).not.toHaveBeenCalled();

        supabase.auth.updateUser.mockResolvedValueOnce({ error: { code: 'same_password' } });
        fill('Confirmez le mot de passe', 'mandarine-42');
        save();
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('différent de l’ancien'));
        expect(push).not.toHaveBeenCalled();

        save();
        await waitFor(() => expect(push).toHaveBeenCalledWith('/'));
        expect(supabase.auth.updateUser).toHaveBeenLastCalledWith({ password: 'mandarine-42' });
    });
});
