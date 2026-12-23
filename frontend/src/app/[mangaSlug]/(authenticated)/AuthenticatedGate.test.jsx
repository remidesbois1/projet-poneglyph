import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabaseClient';
import AuthenticatedGate from './AuthenticatedGate';

const push = vi.hoisted(() => vi.fn());
const location = vi.hoisted(() => ({ pathname: '' }));
vi.mock('next/navigation', () => ({ usePathname: () => location.pathname, useRouter: () => ({ push }) }));
vi.mock('@/lib/supabaseClient', () => ({
    supabase: { auth: {
        getSession: vi.fn(), signOut: vi.fn(async () => ({ error: null })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    } },
}));

const Status = ({ name }) => { const { isGuest, authStatus } = useAuth(); return <p>{`${name} : ${isGuest} ${authStatus}`}</p>; };
const visit = (pathname) => {
    location.pathname = pathname;
    return render(<AuthProvider><Status name="site" /><AuthenticatedGate><Status name="page" /></AuthenticatedGate></AuthProvider>);
};

describe('AuthenticatedGate with the real session state', () => {
    beforeEach(() => {
        localStorage.clear();
        push.mockClear();
        supabase.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    });

    it('opens the reader to a new visitor as a guest, for this page only', async () => {
        const { unmount } = visit('/one-piece/annotate/271');
        expect(await screen.findByText('page : true guest')).toBeInTheDocument();
        expect(screen.getByText('site : false unauthenticated')).toBeInTheDocument();
        expect(localStorage.getItem('guest_mode')).toBeNull();
        expect(push).not.toHaveBeenCalled();
        unmount();

        visit('/one-piece/moderation');
        await waitFor(() => expect(push).toHaveBeenCalledWith(expect.stringMatching(/^\/login\?next=/)));
        expect(screen.queryByText(/^page/)).not.toBeInTheDocument();
    });

    it.each([
        ['the marker left by an earlier session', () => localStorage.setItem('poneglyph_had_session', 'true')],
        ['a token Supabase is about to remove', () => localStorage.setItem('sb-project-auth-token', '{}')],
    ])('sends a member back to the login page, thanks to %s', async (_, prepare) => {
        prepare();
        visit('/one-piece/annotate/271');
        await waitFor(() => expect(push).toHaveBeenCalledWith(expect.stringMatching(/^\/login\?next=/)));
        expect(screen.queryByText(/^page/)).not.toBeInTheDocument();
        expect(localStorage.getItem('poneglyph_had_session')).toBe('true');
    });
});
