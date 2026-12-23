import { SEARCH_MODES } from './searchModes';

const DEFAULT_MODE = SEARCH_MODES[0].id;

/** The address holds what makes a search shareable: its text, its mode and its tome. */
export function readSearchUrl(params) {
    const mode = params.get('mode');
    const tome = params.get('tome') ?? '';
    return {
        query: (params.get('q') ?? '').trim(),
        mode: SEARCH_MODES.some(({ id }) => id === mode) ? mode : DEFAULT_MODE,
        tome: /^\d+$/.test(tome) ? tome : 'all',
        isEmpty: !params.has('q') && !params.has('mode') && !params.has('tome'),
    };
}

export function buildSearchParams({ query, mode, tome }) {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (mode !== DEFAULT_MODE) params.set('mode', mode);
    if (tome !== 'all') params.set('tome', tome);
    return params.toString();
}

/** The search left in this tab, unless the address asks for another one. */
export function readSavedSearch(mangaSlug, url) {
    let saved;
    try {
        saved = JSON.parse(sessionStorage.getItem(`search_state_${mangaSlug}`));
    } catch {
        return null;
    }
    if (!saved) return null;
    const matches = (saved.submittedTerm ?? '') === url.query
        && saved.searchMode === url.mode
        && (saved.selectedTome ?? 'all') === url.tome;
    return url.isEmpty || matches ? saved : null;
}
