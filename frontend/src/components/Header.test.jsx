import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Header from './Header';
import { useAuth } from '@/context/AuthContext';
import { useUserProfile } from '@/hooks/useUserProfile';
import { useManga } from '@/context/MangaContext';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';


vi.mock('@/context/AuthContext');
vi.mock('@/hooks/useUserProfile');
vi.mock('@/context/MangaContext');
vi.mock('next/navigation', () => ({
    usePathname: vi.fn(),
    useRouter: vi.fn(),
    useSearchParams: vi.fn(),
}));


global.ResizeObserver = class {
    observe() { }
    unobserve() { }
    disconnect() { }
};

describe('Header Links Access Roles', () => {
    beforeEach(() => {
        vi.clearAllMocks();

        
        useManga.mockReturnValue({ mangaSlug: 'test-manga' });
        usePathname.mockReturnValue('/test-manga/dashboard');

        
        const mockSearchParams = new URLSearchParams();
        useSearchParams.mockReturnValue(mockSearchParams);
        useRouter.mockReturnValue({ push: vi.fn() });
    });

    it('shows public links only for Guest users', () => {
        useAuth.mockReturnValue({ user: null, isGuest: true });
        useUserProfile.mockReturnValue({ profile: null });

        render(<Header onOpenApiKeyModal={vi.fn()} />);

        

        
        expect(screen.queryAllByText('Bibliothèque').length).toBeGreaterThan(0);
        expect(screen.queryAllByText('Recherche').length).toBeGreaterThan(0);

        
        
        expect(screen.queryByText('Mes soumissions')).not.toBeInTheDocument();
        expect(screen.queryByText('Modération')).not.toBeInTheDocument();
        expect(screen.queryByText('Admin')).not.toBeInTheDocument();
        expect(screen.queryByText('Explorateur')).not.toBeInTheDocument();
    });

    it('shows User links for authenticated users without special roles', () => {
        useAuth.mockReturnValue({ user: { email: 'user@test.com' }, isGuest: false });
        useUserProfile.mockReturnValue({ profile: { role: 'User' } });

        render(<Header onOpenApiKeyModal={vi.fn()} />);

        
        expect(screen.queryAllByText('Bibliothèque').length).toBeGreaterThan(0);
        expect(screen.queryAllByText('Recherche').length).toBeGreaterThan(0);

        
        expect(screen.getByRole('link', { name: 'Mes soumissions' })).toHaveAttribute('href', '/test-manga/my-submissions');

        
        expect(screen.queryByText('Modération')).not.toBeInTheDocument();
        expect(screen.queryByText('Admin')).not.toBeInTheDocument();
        expect(screen.queryByText('Explorateur')).not.toBeInTheDocument();
    });

    it('preserves the selected moderation tab in the login return URL', () => {
        useAuth.mockReturnValue({ user: null, isGuest: true });
        useUserProfile.mockReturnValue({ profile: null });
        usePathname.mockReturnValue('/test-manga/moderation');
        useSearchParams.mockReturnValue(new URLSearchParams('view=submissions'));

        render(<Header onOpenApiKeyModal={vi.fn()} />);

        expect(screen.getByRole('link', { name: 'Connexion' })).toHaveAttribute('href', '/login?next=%2Ftest-manga%2Fmoderation%3Fview%3Dsubmissions');
    });

    it('shows Modo links for Moderators', () => {
        useAuth.mockReturnValue({ user: { email: 'modo@test.com' }, isGuest: false });
        useUserProfile.mockReturnValue({ profile: { role: 'Modo' } });

        render(<Header onOpenApiKeyModal={vi.fn()} />);

        expect(screen.getByRole('link', { name: 'Mes soumissions' })).toHaveAttribute('href', '/test-manga/my-submissions');
        expect(screen.queryAllByText('Modération').length).toBeGreaterThan(0);

        
        expect(screen.queryByText('Admin')).not.toBeInTheDocument();
        expect(screen.queryByText('Explorateur')).not.toBeInTheDocument();
    });

    it('shows all links for Admins', () => {
        useAuth.mockReturnValue({ user: { email: 'admin@test.com' }, isGuest: false });
        useUserProfile.mockReturnValue({ profile: { role: 'Admin' } });

        render(<Header onOpenApiKeyModal={vi.fn()} />);

        expect(screen.getByRole('link', { name: 'Mes soumissions' })).toHaveAttribute('href', '/test-manga/my-submissions');
        expect(screen.queryAllByText('Modération').length).toBeGreaterThan(0);
        expect(screen.queryAllByText('Admin').length).toBeGreaterThan(0);
        expect(screen.queryAllByText('Explorateur').length).toBeGreaterThan(0);
    });

    describe('mobile menu', () => {
        const openMenu = () => {
            fireEvent.click(screen.getByRole('button', { name: 'Ouvrir le menu' }));
            return within(screen.getByRole('dialog', { name: 'Menu' }));
        };

        it('offers every admin page that exists, without the removed glossary', () => {
            useAuth.mockReturnValue({ user: { email: 'admin@test.com' }, isGuest: false });
            useUserProfile.mockReturnValue({ profile: { role: 'Admin' } });
            render(<Header onOpenApiKeyModal={vi.fn()} />);
            const menu = openMenu();
            expect(menu.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
                '/test-manga/dashboard', '/test-manga/search', '/test-manga/my-submissions', '/test-manga/moderation', '/test-manga/admin',
                '/test-manga/admin?tab=covers', '/test-manga/admin?tab=security', '/test-manga/admin/data',
                '/mon-compte', '/mentions-legales', '/confidentialite',
            ]);
        });

        it('closes after a choice and opens the key dialog', async () => {
            const onOpenApiKeyModal = vi.fn();
            useAuth.mockReturnValue({ user: null, isGuest: true });
            useUserProfile.mockReturnValue({ profile: null });
            render(<Header onOpenApiKeyModal={onOpenApiKeyModal} />);

            const link = openMenu().getByRole('link', { name: 'Recherche' });
            expect(screen.queryByRole('link', { name: 'Mon compte' })).not.toBeInTheDocument();
            link.addEventListener('click', event => event.preventDefault());
            fireEvent.click(link);
            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

            fireEvent.click(openMenu().getByRole('button', { name: 'Clés API IA' }));
            expect(onOpenApiKeyModal).toHaveBeenCalledTimes(1);
            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        });
    });
});
