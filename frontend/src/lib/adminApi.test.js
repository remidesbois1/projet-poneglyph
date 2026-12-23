import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./supabaseSession', () => ({
    getSupabaseSession: vi.fn(async () => ({ access_token: 'token', user: { id: 'admin' } })), refreshSupabaseSession: vi.fn(),
}));
const { default: client } = await import('./apiClient');
const api = await import('./adminApi');

let requests;
beforeEach(() => {
    requests = [];
    window.history.replaceState(null, '', '/berserk/moderation');
    client.defaults.adapter = async (config) => {
        requests.push(config);
        return { status: 200, data: {}, headers: {}, config };
    };
});

describe('moderation scope', () => {
    it.each([
        ['approvePagesOfManga', []], ['validateBubblesOfManga', []], ['getPagesToReview', []], ['getBubblesToReview', [1, 5]],
    ])('%s targets the displayed manga, even when the address bar differs', async (name, rest) => {
        await api[name]('one-piece', ...rest);
        expect(requests[0].params.manga).toBe('one-piece');
        expect(requests[0].headers.get('Authorization')).toBe('Bearer token');
    });

    it.each(['approvePagesOfManga', 'validateBubblesOfManga'])('%s refuses to run without a manga', (name) => {
        expect(() => api[name](undefined)).toThrow('Série manquante');
        expect(requests).toEqual([]);
    });
});

it('forces a deletion only when asked', async () => {
    await api.deleteCatalogItem('chapter', 12);
    await api.deleteCatalogItem('tome', 3, { force: true });
    expect(requests.map(({ url, params }) => [url, params.force])).toEqual([['/admin/chapitres/12', undefined], ['/admin/tomes/3', true]]);
});

it.each([
    ['/mon-compte', undefined], ['/reinitialiser-mot-de-passe', undefined], ['/mentions-legales', undefined],
    ['/confidentialite', undefined], ['/sandbox/surya', undefined], ['/login', undefined], ['/', undefined], ['/berserk/search', 'berserk'],
])('reads the manga of %s from the address bar as %s', async (path, manga) => {
    window.history.replaceState(null, '', path);
    await client.get('/tomes');
    expect(requests[0].params?.manga).toBe(manga);
});
