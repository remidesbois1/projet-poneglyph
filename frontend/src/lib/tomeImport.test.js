import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    analyzeTomePages, ExistingChaptersError, findExistingChapterNumbers, getChapterIssues, importTome, restorePages, summarizeImport,
} from './tomeImport';

const chapters = [
    { id: 'a', numero: 1, titre: 'Un' },
    { id: 'b', numero: 2, titre: 'Deux' },
];
const pages = [
    { id: 'p1', index: 0, chapterId: 'a', blob: new Blob(['1']) },
    { id: 'p2', index: 1, chapterId: 'a', blob: new Blob(['2']) },
    { id: 'p3', index: 2, chapterId: 'b', blob: new Blob(['3']) },
];

describe('getChapterIssues', () => {
    it('refuses duplicate, existing, invalid, untitled and empty chapters', () => {
        const list = [
            { id: 'a', numero: 5, titre: 'A' }, { id: 'b', numero: 5, titre: 'B' }, { id: 'c', numero: 7, titre: 'C' },
            { id: 'd', numero: '', titre: 'D' }, { id: 'e', numero: 8, titre: ' ' }, { id: 'f', numero: 9, titre: 'F' }, { id: 'g', numero: 10, titre: 'G' },
        ];
        const assigned = ['a', 'b', 'c', 'd', 'e', 'g'].map((chapterId, index) => ({ id: String(index), chapterId }));
        const issues = getChapterIssues(list, assigned, new Set([7]));
        expect(issues.get('a')).toBe('Le numéro 5 est utilisé plusieurs fois.');
        expect(issues.get('b')).toBe('Le numéro 5 est utilisé plusieurs fois.');
        expect(issues.get('c')).toBe('Le chapitre 7 existe déjà dans ce tome.');
        expect(issues.get('d')).toBe('Numéro de chapitre invalide.');
        expect(issues.get('e')).toBe('Le chapitre 8 n’a pas de titre.');
        expect(issues.get('f')).toBe('Le chapitre 9 n’a aucune page.');
        expect(issues.has('g')).toBe(false);
    });
});

it('lets an import resume a chapter that was created without any page', async () => {
    const getChapterPages = vi.fn(async (id) => ({ data: id === 20 ? [] : [{ id: 1 }] }));
    const numbers = await findExistingChapterNumbers('9', {
        getChapters: async () => ({ data: [
            { id: 10, numero: 1, global_status: 'completed' },
            { id: 20, numero: 2, global_status: 'empty' },
            { id: 30, numero: 3, global_status: 'empty' },
        ] }),
        getChapterPages,
    });
    expect(numbers).toEqual(new Set([1, 3]));
    expect(getChapterPages).toHaveBeenCalledTimes(2);
});

describe('importTome', () => {
    let deps;
    beforeEach(() => {
        deps = {
            tomeId: '9', chapters, pages, importId: 'import-1', uploads: new Map(),
            loadExistingNumbers: vi.fn(async () => new Set()),
            encodePage: vi.fn(async (blob) => new Blob([blob], { type: 'image/webp' })),
            uploadPage: vi.fn(async (form) => ({ data: { url: `stored:${form.get('key')}` } })),
            createChapters: vi.fn(async (_, [chapter]) => ({ data: { results: [{ numero: chapter.numero, id: 1, pages: chapter.pages.length }] } })),
        };
    });

    it('sends nothing at all when a chapter already exists', async () => {
        deps.loadExistingNumbers.mockResolvedValue(new Set([2]));
        await expect(importTome(deps)).rejects.toBeInstanceOf(ExistingChaptersError);
        expect(deps.encodePage).not.toHaveBeenCalled();
        expect(deps.uploadPage).not.toHaveBeenCalled();
        expect(deps.createChapters).not.toHaveBeenCalled();
    });

    it('sends nothing when existing chapters cannot be checked', async () => {
        deps.loadExistingNumbers.mockRejectedValue(new Error('network'));
        await expect(importTome(deps)).rejects.toThrow('network');
        expect(deps.uploadPage).not.toHaveBeenCalled();
    });

    it('stores every page under the import id with an extension matching its real type', async () => {
        const progress = [];
        const results = await importTome({ ...deps, onProgress: (value) => progress.push(value) });
        const forms = deps.uploadPage.mock.calls.map(([form]) => form);
        expect(forms.map((form) => form.get('key')).sort()).toEqual([
            'tome-9/chapitre-1/1.webp', 'tome-9/chapitre-1/2.webp', 'tome-9/chapitre-2/1.webp',
        ]);
        expect(forms.every((form) => form.get('import_id') === 'import-1')).toBe(true);
        expect(deps.createChapters.mock.calls[0]).toEqual(['9', [{
            numero: 1, titre: 'Un',
            pages: [{ numero_page: 1, url_image: 'stored:tome-9/chapitre-1/1.webp' }, { numero_page: 2, url_image: 'stored:tome-9/chapitre-1/2.webp' }],
        }]]);
        expect(progress.at(-1)).toEqual({ done: 3, total: 3, numero: 2 });
        expect(summarizeImport(results)).toMatchObject({ title: 'Import terminé', remaining: 0 });
    });

    it('keeps the other chapters when one fails, then retries it without resending stored pages', async () => {
        deps.createChapters.mockRejectedValueOnce({ response: { status: 500, data: { error: 'Base indisponible.' } } });
        const first = await importTome(deps);
        expect(first.map(({ status, error }) => [status, error])).toEqual([['failed', 'Base indisponible.'], ['created', undefined]]);
        expect(summarizeImport(first)).toMatchObject({ tone: 'warning', created: 1, failed: 1 });
        const retried = await importTome({ ...deps, chapters: [chapters[0]], isRetry: true });
        expect(retried).toEqual([{ chapterId: 'a', numero: 1, status: 'created', pages: 2 }]);
        expect(deps.uploadPage).toHaveBeenCalledTimes(3);
    });

    it('does not create a chapter whose page upload was refused', async () => {
        deps.uploadPage.mockRejectedValue({ response: { status: 409, data: { code: 'PAGE_KEY_EXISTS', error: 'Une autre image existe à cet endroit.' } } });
        const results = await importTome(deps);
        expect(results.every((result) => result.status === 'failed' && result.error === 'Une autre image existe à cet endroit.')).toBe(true);
        expect(deps.createChapters).not.toHaveBeenCalled();
        expect(summarizeImport(results)).toMatchObject({ tone: 'error', title: 'Aucun chapitre importé' });
    });

    it.each([
        ['a 409 answer', () => { throw { response: { status: 409, data: { code: 'CHAPTERS_EXIST', results: [{ error: 'Le chapitre 1 existe déjà.' }] } } }; }],
        ['a skipped result', () => ({ data: { results: [{ numero: 1, error: 'Le chapitre 1 existe déjà.' }] } })],
    ])('reports %s as a conflict, never as a success', async (_, answer) => {
        deps.createChapters.mockImplementation(async () => answer());
        const [result] = await importTome({ ...deps, chapters: [chapters[0]] });
        expect(result).toMatchObject({ status: 'exists', error: 'Le chapitre 1 existe déjà.' });
        expect(summarizeImport([result]).failed).toBe(0);
    });

    it('marks a chapter that appeared before a retry instead of importing it twice', async () => {
        deps.loadExistingNumbers.mockResolvedValue(new Set([1]));
        const results = await importTome({ ...deps, isRetry: true });
        expect(results.map((result) => result.status)).toEqual(['exists', 'created']);
        expect(deps.uploadPage).toHaveBeenCalledTimes(1);
    });

    it('stops after the running pages when the user asks, without creating the chapter', async () => {
        const controller = new AbortController();
        deps.uploadPage.mockImplementation(async () => { controller.abort(); return { data: { url: 'stored' } }; });
        const results = await importTome({ ...deps, signal: controller.signal });
        expect(results.map((result) => result.status)).toEqual(['failed', 'failed']);
        expect(deps.createChapters).not.toHaveBeenCalled();
    });

    it('does not try the next chapters once the session is refused', async () => {
        deps.uploadPage.mockRejectedValue({ response: { status: 401, data: {} } });
        const results = await importTome(deps);
        expect(results.map((result) => result.status)).toEqual(['failed', 'failed']);
        expect(deps.uploadPage.mock.calls.length).toBeLessThanOrEqual(2);
    });
});

it('restores removed pages at their place and forgets a deleted chapter', () => {
    const removed = [{ ...pages[1], removalReason: 'manual' }, { id: 'p0', index: -1, chapterId: 'gone', removalReason: 'annexe' }];
    const restored = restorePages([pages[0], pages[2]], removed, chapters);
    expect(restored.map(({ id, chapterId }) => [id, chapterId])).toEqual([['p0', null], ['p1', 'a'], ['p2', 'a'], ['p3', 'b']]);
});

describe('analyzeTomePages', () => {
    const type = (label, confidence = 0.999) => ({ label, confidence });
    const scanned = [
        { id: 'summary', index: 0, pageType: type('summary') },
        { id: 'annexe', index: 1, pageType: type('annexe') },
        { id: 'story1', index: 2, pageType: type('story_page') },
        { id: 'story2', index: 3, pageType: type('story_page') },
    ];
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

    it('removes nothing when the local model fails', async () => {
        const result = await analyzeTomePages(scanned, { classify: vi.fn().mockRejectedValue(new Error('404')) });
        expect(result.pages).toBe(scanned);
        expect(result.removedPages).toEqual([]);
        expect(result.warning).toContain('Aucune page n’a été retirée');
    });

    it('lists the removed pages with a reason and pre-assigns the chapters of the summary', async () => {
        const result = await analyzeTomePages(scanned, {
            classify: async (value) => value, apiKey: 'key',
            analyzeSummary: async () => ({ chapters: [{ number: 1, startPage: 3, title: 'A' }, { number: 2, startPage: 4, title: 'B' }] }),
        });
        expect(result.removedPages.map(({ id, removalReason }) => [id, removalReason])).toEqual([['summary', 'summary'], ['annexe', 'annexe']]);
        expect(result.chapters.map((chapter) => chapter.numero)).toEqual([1, 2]);
        expect(result.pages.map((page) => page.chapterId)).toEqual(result.chapters.map((chapter) => chapter.id));
    });

    it('keeps the sorted pages when Gemini fails', async () => {
        const result = await analyzeTomePages(scanned, {
            classify: async (value) => value, apiKey: 'key', analyzeSummary: vi.fn().mockRejectedValue(new Error('quota')),
        });
        expect(result.pages.map((page) => page.id)).toEqual(['story1', 'story2']);
        expect(result.warning).toContain('lecture du sommaire a échoué');
    });
});
