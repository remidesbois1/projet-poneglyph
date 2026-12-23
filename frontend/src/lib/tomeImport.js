import { buildPageTypeImportPlan } from './pageTypeSlicing';

export const CHAPTER_COLOR_COUNT = 8;
const MAX_CHAPTER_NUMBER = 100_000;
const UPLOAD_CONCURRENCY = 3;
const PAGE_EXTENSIONS = { 'image/avif': 'avif', 'image/webp': 'webp', 'image/jpeg': 'jpg' };

export const REMOVAL_REASONS = Object.freeze({ annexe: 'Annexe', summary: 'Sommaire', manual: 'Retirée à la main' });

export function pagesOfChapter(pages, chapterId) {
    return pages.filter((page) => page.chapterId === chapterId);
}

/** Puts pages back at their place in the archive. */
export function restorePages(pages, restored, chapters) {
    const chapterIds = new Set(chapters.map((chapter) => chapter.id));
    return [...pages, ...restored.map((page) => ({
        ...page, chapterId: chapterIds.has(page.chapterId) ? page.chapterId : null,
    }))].sort((left, right) => left.index - right.index);
}

/** First blocking problem of each chapter, by chapter id. */
export function getChapterIssues(chapters, pages, existingNumbers = new Set()) {
    const occurrences = new Map();
    for (const { numero } of chapters) occurrences.set(numero, (occurrences.get(numero) || 0) + 1);
    const issues = new Map();
    for (const { id, numero, titre } of chapters) {
        if (!Number.isInteger(numero) || numero < 1 || numero > MAX_CHAPTER_NUMBER) issues.set(id, 'Numéro de chapitre invalide.');
        else if (occurrences.get(numero) > 1) issues.set(id, `Le numéro ${numero} est utilisé plusieurs fois.`);
        else if (existingNumbers.has(numero)) issues.set(id, `Le chapitre ${numero} existe déjà dans ce tome.`);
        else if (!titre.trim()) issues.set(id, `Le chapitre ${numero} n’a pas de titre.`);
        else if (!pages.some((page) => page.chapterId === id)) issues.set(id, `Le chapitre ${numero} n’a aucune page.`);
    }
    return issues;
}

/** Numbers that would collide. A chapter left without pages by an interrupted import can be resumed. */
export async function findExistingChapterNumbers(tomeId, { getChapters, getChapterPages }) {
    const { data: chapters } = await getChapters(tomeId);
    const checked = await Promise.all((chapters || []).map(async (chapter) => {
        if (chapter.global_status !== 'empty') return chapter.numero;
        const { data: pages } = await getChapterPages(chapter.id);
        return pages?.length ? chapter.numero : null;
    }));
    return new Set(checked.filter((numero) => numero !== null));
}

export class ExistingChaptersError extends Error {
    constructor(numbers) {
        const list = numbers.join(', ');
        super(numbers.length === 1
            ? `Le chapitre ${list} existe déjà dans ce tome. Rien n’a été envoyé : changez son numéro ou retirez-le.`
            : `Les chapitres ${list} existent déjà dans ce tome. Rien n’a été envoyé : changez leurs numéros ou retirez-les.`);
        this.name = 'ExistingChaptersError';
        this.numbers = numbers;
    }
}

function describeError(error) {
    return error?.response?.data?.results?.[0]?.error || error?.response?.data?.error || error?.message || 'Erreur inconnue.';
}

async function uploadChapterPages({ tomeId, chapter, pages, importId, uploads, encodePage, uploadPage, onPageDone, signal }) {
    let next = 0;
    let failed = false;
    const worker = async () => {
        while (next < pages.length && !failed) {
            const pageNumber = ++next;
            const page = pages[pageNumber - 1];
            try {
                signal?.throwIfAborted();
                if (!uploads.has(page.id)) {
                    const blob = await encodePage(page.blob);
                    const extension = PAGE_EXTENSIONS[blob.type];
                    if (!extension) throw new Error('Format d’image non pris en charge.');
                    signal?.throwIfAborted();
                    const form = new FormData();
                    // The server stores the file under a prefix of its own built from import_id.
                    form.append('import_id', importId);
                    form.append('key', `tome-${tomeId}/chapitre-${chapter.numero}/${pageNumber}.${extension}`);
                    form.append('file', blob, `page.${extension}`);
                    const { data } = await uploadPage(form, { signal });
                    uploads.set(page.id, data.url);
                }
                onPageDone();
            } catch (error) {
                failed = true;
                throw error;
            }
        }
    };
    const outcomes = await Promise.allSettled(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, pages.length) }, worker));
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    if (rejected) throw rejected.reason;
}

/**
 * Imports chapters one by one and reports what really happened to each:
 * `created`, `exists` (another chapter owns the number) or `failed` (can be retried).
 * `uploads` maps page ids to stored URLs, so a retry never resends a finished page.
 */
export async function importTome({
    tomeId, chapters, pages, importId, uploads = new Map(), isRetry = false,
    loadExistingNumbers, encodePage, uploadPage, createChapters, onProgress = () => {}, signal,
}) {
    const existingNumbers = await loadExistingNumbers(tomeId);
    const conflicts = chapters.filter((chapter) => existingNumbers.has(chapter.numero));
    if (conflicts.length && !isRetry) throw new ExistingChaptersError(conflicts.map((chapter) => chapter.numero));

    const total = chapters.reduce((sum, chapter) => sum + pagesOfChapter(pages, chapter.id).length, 0);
    let done = 0;
    let fatalMessage = null;
    const results = [];
    for (const chapter of chapters) {
        const result = { chapterId: chapter.id, numero: chapter.numero };
        const chapterPages = pagesOfChapter(pages, chapter.id);
        if (existingNumbers.has(chapter.numero)) {
            results.push({
                ...result, status: 'exists',
                error: 'Ce chapitre existe dans le tome : l’essai précédent a peut-être abouti. Vérifiez-le dans l’explorateur.',
            });
            continue;
        }
        if (fatalMessage) {
            results.push({ ...result, status: 'failed', error: fatalMessage });
            continue;
        }
        try {
            const onPageDone = () => { done += 1; onProgress({ done, total, numero: chapter.numero }); };
            await uploadChapterPages({
                tomeId, chapter, pages: chapterPages, importId, uploads, encodePage, uploadPage, onPageDone, signal,
            });
            signal?.throwIfAborted();
            const { data } = await createChapters(tomeId, [{
                numero: chapter.numero,
                titre: chapter.titre.trim(),
                pages: chapterPages.map((page, index) => ({ numero_page: index + 1, url_image: uploads.get(page.id) })),
            }]);
            const created = data?.results?.[0];
            if (created?.error) results.push({ ...result, status: 'exists', error: created.error });
            else results.push({ ...result, status: 'created', pages: created?.pages ?? chapterPages.length });
        } catch (error) {
            const httpStatus = error?.response?.status;
            if (signal?.aborted) {
                fatalMessage = 'Import arrêté avant la fin de ce chapitre.';
                results.push({ ...result, status: 'failed', error: fatalMessage });
                continue;
            }
            // Without a valid session every other chapter would fail the same way.
            if (httpStatus === 401 || httpStatus === 403) fatalMessage = 'Session expirée ou accès refusé. Reconnectez-vous puis réessayez.';
            const exists = error?.response?.data?.code === 'CHAPTERS_EXIST';
            results.push({ ...result, status: exists ? 'exists' : 'failed', error: fatalMessage || describeError(error) });
        }
    }
    return results;
}

export function summarizeImport(results) {
    const created = results.filter((result) => result.status === 'created').length;
    const failed = results.filter((result) => result.status === 'failed').length;
    const remaining = results.length - created;
    if (remaining === 0) return { tone: 'success', title: 'Import terminé', created, failed, remaining };
    return created === 0
        ? { tone: 'error', title: 'Aucun chapitre importé', created, failed, remaining }
        : { tone: 'warning', title: `Import incomplet : ${created} chapitre(s) importé(s) sur ${results.length}`, created, failed, remaining };
}

/** Classifies the pages, then asks Gemini for the chapters listed in the summary. */
export async function analyzeTomePages(pages, { classify, analyzeSummary, apiKey, onStage = () => {} }) {
    const unassigned = (warning) => ({ pages, chapters: [], removedPages: [], warning });
    let classified;
    try {
        classified = await classify(pages);
    } catch (error) {
        console.error('Page type analysis error:', error);
        return unassigned('L’analyse automatique des pages a échoué. Aucune page n’a été retirée ; définissez les chapitres à la main.');
    }

    const initialPlan = buildPageTypeImportPlan(classified);
    const summaryIds = new Set(initialPlan.summaryCandidates.map(({ page }) => page.id));
    const removedPages = [
        ...initialPlan.autoDeletedPages.filter((page) => !summaryIds.has(page.id)).map((page) => ({ ...page, removalReason: 'annexe' })),
        ...initialPlan.summaryCandidates.map(({ page }) => ({ ...page, removalReason: 'summary' })),
    ].sort((left, right) => left.index - right.index);
    const { summaryPage } = initialPlan;
    const manual = (warning) => ({ pages: initialPlan.retainedPages, chapters: [], removedPages, warning });
    if (!summaryPage) return manual('Aucun sommaire n’a été détecté avec assez de confiance. Définissez les chapitres à la main.');
    if (!apiKey) return manual('Sommaire détecté, mais votre clé Gemini manque. Ajoutez-la depuis le menu « Clés API IA », ou définissez les chapitres à la main.');

    try {
        onStage('summary');
        const summary = await analyzeSummary(summaryPage.blob, { pageCount: classified.length, summaryPage: summaryPage.index + 1 }, apiKey);
        const plan = buildPageTypeImportPlan(classified, summary.chapters);
        const assignments = new Map();
        const starts = new Set();
        const chapters = plan.chapters.map((proposal, position) => {
            const id = crypto.randomUUID();
            proposal.pageIds.forEach((pageId) => assignments.set(pageId, id));
            starts.add(proposal.startPage - 1);
            return { id, numero: proposal.chapterNumber, titre: proposal.title, colorIndex: position % CHAPTER_COLOR_COUNT };
        });
        return {
            pages: plan.retainedPages.map((page) => ({
                ...page, chapterId: assignments.get(page.id) || null, suggestedChapterStart: starts.has(page.index),
            })),
            chapters, removedPages, warning: '',
        };
    } catch (error) {
        console.error('Summary analysis error:', error);
        return manual('La lecture du sommaire a échoué. Définissez les chapitres à la main.');
    }
}
