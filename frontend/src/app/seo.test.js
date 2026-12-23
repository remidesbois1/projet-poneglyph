// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const catalog = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));
vi.mock('@/lib/server/mangas', () => ({ listMangasForPrerender: catalog.list, getEnabledManga: catalog.get }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));
vi.mock('./[mangaSlug]/MangaShell', () => ({ default: () => null }));
vi.mock('./[mangaSlug]/search/SearchClient', () => ({ default: () => null }));

import robots from './robots';
import sitemap from './sitemap';
import MangaLayout from './[mangaSlug]/layout';
import { generateMetadata } from './[mangaSlug]/search/page';

const params = Promise.resolve({ mangaSlug: 'one-piece' });

describe('indexing', () => {
    it('lists the series of the catalogue, and still answers without it', async () => {
        catalog.list.mockResolvedValueOnce([{ slug: 'one-piece' }]).mockResolvedValueOnce(null);
        const urls = (await sitemap()).map(entry => entry.url);
        expect(urls).toContain('https://poneglyph.fr/one-piece/search');
        expect(urls).toContain('https://poneglyph.fr/confidentialite');
        expect((await sitemap()).map(entry => entry.url)).toContain('https://poneglyph.fr');
    });

    it('closes the admin routes where they really are', () => {
        expect(robots().rules.disallow).toEqual(expect.arrayContaining(['/*/admin', '/*/moderation', '/*?q=']));
    });

    it('answers 404 for an unknown series instead of inventing its name', async () => {
        catalog.get.mockResolvedValue(null);
        await expect(MangaLayout({ params, children: null })).rejects.toThrow('NEXT_NOT_FOUND');
        expect(await generateMetadata({ params })).toEqual({});
    });

    it('names the page after the real title, under one canonical address', async () => {
        catalog.get.mockResolvedValue({ slug: 'one-piece', titre: 'One Piece' });
        expect(await generateMetadata({ params })).toMatchObject({ title: 'Recherche One Piece', alternates: { canonical: '/one-piece/search' } });
    });
});
