// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('server catalogue', () => {
    let mangas;
    beforeEach(async () => {
        vi.resetModules();
        vi.stubGlobal('fetch', vi.fn());
        vi.spyOn(console, 'error').mockImplementation(() => {});
        mangas = await import('./mangas');
    });
    afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

    it('reads only enabled series and lets Next.js renew them', async () => {
        fetch.mockResolvedValue(reply(200, [{ slug: 'one-piece' }]));
        expect(await mangas.listEnabledMangas()).toEqual([{ slug: 'one-piece' }]);
        const [url, options] = fetch.mock.calls[0];
        expect(String(url)).toContain('enabled=eq.true');
        expect(options.next).toEqual({ revalidate: mangas.CATALOG_REVALIDATE_SECONDS });
    });

    it('answers null for an unknown series and throws when the catalogue cannot be read', async () => {
        fetch.mockResolvedValueOnce(reply(200, []));
        expect(await mangas.getEnabledManga('inconnu')).toBeNull();
        fetch.mockResolvedValue(reply(400, { message: 'panne', code: '42501' }));
        await expect(mangas.getEnabledManga('one-piece')).rejects.toThrow('Catalogue indisponible');
    });

    it('survives an outage at build time only', async () => {
        fetch.mockImplementation(async () => reply(400, { message: 'panne' }));
        await expect(mangas.listMangasForPrerender()).rejects.toThrow('Catalogue indisponible');
        vi.stubEnv('NEXT_PHASE', 'phase-production-build');
        expect(await mangas.listMangasForPrerender()).toBeNull();
    });
});
