import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_STATUS, useAuth } from '@/context/AuthContext';
import { usePathname, useRouter } from 'next/navigation';
import AuthenticatedLayout, { metadata } from './layout';

vi.mock('@/context/AuthContext', async (importOriginal) => {
    const actual = await importOriginal();
    return { ...actual, useAuth: vi.fn() };
});
vi.mock('next/navigation', () => ({ usePathname: vi.fn(), useRouter: vi.fn() }));

describe('AuthenticatedLayout', () => {
    let push;

    beforeEach(() => {
        vi.clearAllMocks();
        push = vi.fn();
        useRouter.mockReturnValue({ push });
        usePathname.mockReturnValue('/one-piece/moderation');
    });

    it('renders a loading state while authentication initializes', () => {
        useAuth.mockReturnValue({
            authStatus: AUTH_STATUS.LOADING,
            loading: true,
            error: null,
            retry: vi.fn(),
        });

        const { container } = render(
            <AuthenticatedLayout><div>Private</div></AuthenticatedLayout>
        );

        expect(container.querySelector('.animate-spin')).toBeInTheDocument();
        expect(screen.queryByText('Private')).not.toBeInTheDocument();
        expect(push).not.toHaveBeenCalled();
    });

    it('shows a recoverable error without redirecting', () => {
        const retry = vi.fn();
        useAuth.mockReturnValue({
            authStatus: AUTH_STATUS.ERROR,
            loading: false,
            error: new Error('Réseau indisponible'),
            retry,
        });

        render(<AuthenticatedLayout><div>Private</div></AuthenticatedLayout>);
        fireEvent.click(screen.getByRole('button', { name: 'Réessayer' }));

        expect(screen.getByRole('alert')).toHaveTextContent('Réseau indisponible');
        expect(retry).toHaveBeenCalledTimes(1);
        expect(push).not.toHaveBeenCalled();
    });

    it('redirects only after authentication resolves as unauthenticated', () => {
        useAuth.mockReturnValue({
            authStatus: AUTH_STATUS.UNAUTHENTICATED,
            loading: false,
            error: null,
            retry: vi.fn(),
        });

        render(<AuthenticatedLayout><div>Private</div></AuthenticatedLayout>);

        expect(screen.queryByText('Private')).not.toBeInTheDocument();
        expect(push).toHaveBeenCalledWith('/login?next=%2F');
    });

    it.each([AUTH_STATUS.AUTHENTICATED, AUTH_STATUS.GUEST])(
        'renders the reader for %s access',
        (authStatus) => {
            usePathname.mockReturnValue('/one-piece/annotate/271');
            useAuth.mockReturnValue({
                authStatus,
                loading: false,
                error: null,
                retry: vi.fn(),
            });

            render(<AuthenticatedLayout><div>Private</div></AuthenticatedLayout>);

            expect(screen.getByText('Private')).toBeInTheDocument();
            expect(push).not.toHaveBeenCalled();
        }
    );

    it('keeps the connected space out of search engines', () => {
        expect(metadata.robots).toEqual({ index: false });
    });
});

describe('login wall around the public reader', () => {
    const visitor = { authStatus: AUTH_STATUS.UNAUTHENTICATED, hadSession: false, isGuest: false, loading: false, error: null, retry: vi.fn() };
    let push;

    beforeEach(() => {
        push = vi.fn();
        useRouter.mockReturnValue({ push });
        useAuth.mockReturnValue(visitor);
    });

    it.each([
        ['another route of the connected space', '/one-piece/moderation', {}],
        ['a stored guest mode outside the reader', '/one-piece/my-submissions', { authStatus: AUTH_STATUS.GUEST, isGuest: true }],
        ['a route that only starts like the reader', '/one-piece/annotate', {}],
        ['a member whose session ended', '/one-piece/annotate/271', { hadSession: true }],
    ])('keeps the login page for %s', (_, pathname, state) => {
        usePathname.mockReturnValue(pathname);
        useAuth.mockReturnValue({ ...visitor, ...state });
        render(<AuthenticatedLayout><div>Page floutée</div></AuthenticatedLayout>);
        expect(screen.queryByText('Page floutée')).not.toBeInTheDocument();
        expect(push).toHaveBeenCalledWith('/login?next=%2F');
    });

    it('keeps the outage message when the session cannot be checked', () => {
        usePathname.mockReturnValue('/one-piece/annotate/271');
        useAuth.mockReturnValue({ ...visitor, authStatus: AUTH_STATUS.ERROR });
        render(<AuthenticatedLayout><div>Page floutée</div></AuthenticatedLayout>);
        expect(screen.getByRole('alert')).toHaveTextContent('Connexion indisponible');
    });
});
