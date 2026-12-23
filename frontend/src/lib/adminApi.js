import apiClient from './apiClient';
import { paginationSchema, parsePositiveId } from './inputSchemas';

function requireManga(mangaSlug) {
    // Without a manga the server would act on every series.
    if (!mangaSlug) throw new Error('Série manquante : rechargez la page.');
    return { manga: mangaSlug };
}

export const getPagesToReview = (mangaSlug, { signal } = {}) => apiClient.get('/moderation/pages', {
    params: requireManga(mangaSlug), signal,
});
export const approvePagesOfManga = (mangaSlug) => apiClient.put('/moderation/pages/approve-all', {}, {
    params: requireManga(mangaSlug),
});
export const getBubblesToReview = (mangaSlug, page, limit, { signal } = {}) => apiClient.get('/bulles/pending', {
    params: { ...paginationSchema.parse({ page, limit }), ...requireManga(mangaSlug) }, signal,
});
export const validateBubblesOfManga = (mangaSlug) => apiClient.put('/bulles/validate-all', {}, {
    params: requireManga(mangaSlug),
});

export const getRefusedPages = (mangaSlug, { signal } = {}) => apiClient.get('/user/pages-refusees', {
    params: requireManga(mangaSlug), signal,
});

export const uploadTomePage = (formData, { signal } = {}) => apiClient.post('/admin/upload/page', formData, {
    timeout: 60_000, signal,
});
export const createTomeChapters = (tomeId, chapters, { signal } = {}) => apiClient.post('/admin/tomes/batch-pages', {
    tome_id: tomeId, chapters,
}, { signal });

const CATALOG_PATHS = { tome: 'tomes', chapter: 'chapitres' };
const catalogPath = (kind, id) => `/admin/${CATALOG_PATHS[kind]}/${parsePositiveId(id)}`;
export const updateCatalogItem = (kind, id, changes) => apiClient.patch(catalogPath(kind, id), changes);
export const deleteCatalogItem = (kind, id, { force = false } = {}) => apiClient.delete(catalogPath(kind, id), {
    params: force ? { force: true } : {},
});

export const getBackfills = (mangaSlug, { signal } = {}) => apiClient.get('/admin/ai-models/backfills', {
    params: requireManga(mangaSlug), signal,
});
export const stopBackfill = (provider, mangaSlug) => apiClient.post(
    `/admin/ai-models/backfills/${encodeURIComponent(provider)}/stop`, {}, { params: requireManga(mangaSlug) },
);
