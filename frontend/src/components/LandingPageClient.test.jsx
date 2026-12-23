import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LandingPageClient from './LandingPageClient';

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: undefined }) }));

const series = (...slugs) => slugs.map((slug, index) => ({ id: index, slug, titre: `Série ${slug}`, description: null, cover_url: null }));
const cards = () => within(document.getElementById('mangas')).getAllByRole('link').map(link => link.getAttribute('href'));

describe('landing page', () => {
    beforeEach(() => { window.matchMedia = vi.fn(() => ({ matches: true })); });

    it('searches the only series without asking which one', () => {
        render(<LandingPageClient mangas={[{ id: 1, slug: 'one-piece', titre: 'One Piece' }]} />);
        const field = screen.getByRole('textbox', { name: 'Rechercher dans One Piece' });
        expect(field.form.getAttribute('action')).toBe('/one-piece/search');
        expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'le combat entre Zoro et Mihawk' })).toHaveAttribute('href', expect.stringContaining('/one-piece/search?mode=semantic&q='));
    });

    it('lets the visitor choose the series, without showing One Piece scenes for another one', () => {
        render(<LandingPageClient mangas={series('one-piece', 'kaguya-sama')} />);
        fireEvent.change(screen.getByRole('combobox', { name: 'Chercher dans' }), { target: { value: 'kaguya-sama' } });
        expect(screen.getByRole('textbox', { name: 'Rechercher dans Série kaguya-sama' }).form.getAttribute('action')).toBe('/kaguya-sama/search');
        expect(screen.queryByText(/Zoro/)).not.toBeInTheDocument();
    });

    it('shows every series on demand', () => {
        render(<LandingPageClient mangas={series('a', 'b', 'c', 'd')} />);
        expect(cards()).toHaveLength(3);
        fireEvent.click(screen.getByRole('button', { name: 'Voir les 4 mangas' }));
        expect(cards()).toEqual(['/a/dashboard', '/b/dashboard', '/c/dashboard', '/d/dashboard']);
    });

    it('tells an outage from an empty catalogue', () => {
        const { rerender } = render(<LandingPageClient mangas={[]} />);
        expect(screen.getByText('Aucun manga disponible.')).toBeInTheDocument();
        rerender(<LandingPageClient mangas={[]} catalogUnavailable />);
        expect(screen.getByText(/catalogue est momentanément indisponible/)).toBeInTheDocument();
    });

    it('links the login and the legal pages', () => {
        render(<LandingPageClient mangas={[]} />);
        for (const [name, href] of [['Connexion', '/login'], ['Mentions légales', '/mentions-legales'], ['Confidentialité', '/confidentialite']]) {
            expect(screen.getByRole('link', { name })).toHaveAttribute('href', href);
        }
    });
});
