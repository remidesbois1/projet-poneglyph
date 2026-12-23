"use client";

import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
import { searchBubbles, searchF2llmLocal, searchOcrPageMatch, getMetadataSuggestions, getTomes } from '@/lib/api';
import { generateF2llmBrowserQueryEmbedding } from '@/lib/f2llmBrowserEmbedding';
import {
    createAbortError,
    createSearchRequestLifecycle,
    isAbortError,
    throwIfAborted,
} from '@/lib/searchRequestLifecycle';
import { useDebounce } from '@/hooks/useDebounce';
import { useDetection } from '@/context/DetectionContext';
import { useWorker } from '@/context/WorkerContext';
import { useManga } from '@/context/MangaContext';
import { DETECTION_DOWNLOAD_LABEL, OCR_MODELS } from '@/lib/ocrModels';
import { toast } from "sonner";
import SearchConsole from './SearchConsole';
import { SearchBackdrop, SearchHero, SearchModeSwitch } from './SearchHero';
import SearchResults from './SearchResults';
import { SEMANTIC_EXAMPLES, getSearchMode, getSearchPlaceholder } from './searchModes';
import { buildSearchParams, readSavedSearch, readSearchUrl } from './searchUrl';

const RESULTS_PER_PAGE = 24;
const OCR_RESULTS_LIMIT = 3;
// Image search always reads bubbles with Indra OCR, whatever model the editor has selected.
const OCR_SEARCH_MODEL_KEY = 'indraBubble';
const OCR_SEARCH_PROVIDER = 'readernet+indra';
// Off until enough pages have an F2LLM vector: results would silently miss most of the catalogue.
const LOCAL_SEARCH_ENABLED = process.env.NEXT_PUBLIC_F2LLM_SEARCH_ENABLED === 'true';

function getSearchErrorMessage(error) {
    if (error?.response?.data?.error) return error.response.data.error;
    if (error?.response?.status === 429) return 'Trop de recherches en peu de temps. Réessayez dans quelques minutes.';
    if (error?.code === 'ERR_NETWORK') return 'Le serveur est injoignable. Vérifiez votre connexion, puis réessayez.';
    // Set by the steps that run in the browser, whose own message names the real cause.
    if (error?.isLocalFailure) return error.message;
    return 'Le moteur de recherche est momentanément indisponible.';
}

const localFailure = (label, error) => Object.assign(new Error(`${label} : ${error?.message || error}`), { isLocalFailure: true });

/** The model keeps loading for the next attempt; only this search stops waiting for it. */
const abortable = (promise, signal) => new Promise((resolve, reject) => {
    const handleAbort = () => reject(createAbortError());
    signal.addEventListener('abort', handleAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', handleAbort));
});

const clampDetectedBox = (box, imageWidth, imageHeight) => {
    const pad = 4;
    const x = Math.max(0, Math.floor(Number(box.x || 0)) - pad);
    const y = Math.max(0, Math.floor(Number(box.y || 0)) - pad);
    const right = Math.min(imageWidth, Math.ceil(Number(box.x || 0) + Number(box.w || 0)) + pad);
    const bottom = Math.min(imageHeight, Math.ceil(Number(box.y || 0) + Number(box.h || 0)) + pad);
    const w = Math.max(0, right - x);
    const h = Math.max(0, bottom - y);
    return { x, y, w, h };
};

const noSubscription = () => () => {};

export default function SearchPage() {
    const { mangaSlug } = useManga();
    const url = readSearchUrl(useSearchParams());
    // The server has no sessionStorage: a full page load first renders the address alone, then restores the tab's search.
    const hydrated = useSyncExternalStore(noSubscription, () => true, () => false);
    // Read once: afterwards both the address and the saved search follow the view below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const saved = useMemo(() => (hydrated ? readSavedSearch(mangaSlug, url) : null), [hydrated, mangaSlug]);

    return <SearchView key={`${mangaSlug}:${saved ? 'restored' : 'new'}`} mangaSlug={mangaSlug} ready={hydrated} url={url} saved={saved} />;
}

function SearchView({ mangaSlug, ready, url, saved }) {
    const searchParams = useSearchParams();
    const { detectBubbles, loadDetectionModel } = useDetection();
    const { loadModel: loadOcrModel, runOcr } = useWorker();

    const savedState = saved ?? {};
    const savedOcrProvider = savedState.ocrProvider === OCR_SEARCH_PROVIDER ? savedState.ocrProvider : null;
    const startingMode = savedState.searchMode || url.mode;
    const canRestoreResults = startingMode !== 'ocr' || Boolean(savedOcrProvider);
    const restoredResults = canRestoreResults ? savedState.results || [] : [];
    // A semantic search in the address runs by itself, unless this tab already holds its answer.
    const startsSemanticSearch = startingMode === 'semantic' && url.query.length >= 2 && savedState.settledTerm !== url.query;
    const startingQuery = startsSemanticSearch ? url.query : savedState.query ?? url.query;
    // Same conditions as the search effect below: the very first render already shows the search as running.
    const searchesOnMount = startsSemanticSearch
        || (startingMode === 'keyword' && restoredResults.length === 0 && startingQuery.trim().length >= 2);

    const [query, setQuery] = useState(startingQuery);
    const debouncedQuery = useDebounce(query, 400);

    const [results, setResults] = useState(restoredResults);
    const [totalCount, setTotalCount] = useState(canRestoreResults ? savedState.totalCount || 0 : 0);
    const [isLoading, setIsLoading] = useState(searchesOnMount);
    // The term the displayed results (or their absence) answer, which the field may already have moved on from.
    const [settledTerm, setSettledTerm] = useState(
        canRestoreResults ? savedState.settledTerm ?? null : null
    );
    const [searchError, setSearchError] = useState(null);
    // The last text sent to the search engine: this is what the address shares.
    const [submittedTerm, setSubmittedTerm] = useState(searchesOnMount ? startingQuery.trim() : savedState.submittedTerm || '');
    const [page, setPage] = useState(canRestoreResults ? savedState.page || 1 : 1);
    const [hasMore, setHasMore] = useState(canRestoreResults ? savedState.hasMore || false : false);
    // One of the two semantic engines did not answer: pages may be missing.
    const [isPartial, setIsPartial] = useState(false);
    const [searchMode, setSearchMode] = useState(startingMode);
    const [localOnly, setLocalOnly] = useState(LOCAL_SEARCH_ENABLED && Boolean(savedState.localOnly));
    const useSemantic = searchMode === 'semantic';
    const useOcrSearch = searchMode === 'ocr';
    const [ocrImageFile, setOcrImageFile] = useState(null);
    const [ocrImagePreviewUrl, setOcrImagePreviewUrl] = useState(null);
    const [ocrExtractedBubbles, setOcrExtractedBubbles] = useState(savedOcrProvider ? savedState.ocrExtractedBubbles || [] : []);
    const [ocrProvider, setOcrProvider] = useState(savedOcrProvider);
    const [ocrStatus, setOcrStatus] = useState('');
    const [localModelStatus, setLocalModelStatus] = useState('');
    // Share of the current background task that is done (model download, bubbles read), or null when unknown.
    const [progress, setProgress] = useState(null);
    const [isDraggingImage, setIsDraggingImage] = useState(false);
    const [ocrHasSearched, setOcrHasSearched] = useState(savedOcrProvider ? savedState.ocrHasSearched || false : false);

    const [selectedCharacters, setSelectedCharacters] = useState(savedState.selectedCharacters || []);
    const [selectedArc, setSelectedArc] = useState(savedState.selectedArc || 'all');
    const [selectedTome, setSelectedTome] = useState(savedState.selectedTome || url.tome);

    const [characterSuggestions, setCharacterSuggestions] = useState([]);
    const [arcSuggestions, setArcSuggestions] = useState([]);
    const [tomes, setTomes] = useState([]);

    const searchLifecycleRef = useRef(null);
    if (!searchLifecycleRef.current) {
        searchLifecycleRef.current = createSearchRequestLifecycle();
    }
    const inputRef = useRef(null);
    const scrollRef = useRef(null);
    const consoleAnchorRef = useRef(null);
    const isFirstRun = useRef(true);
    const autoSemanticSearchRef = useRef(startsSemanticSearch);
    const activeLocalSearchRequestIdRef = useRef(null);

    const invalidateActiveSearch = useCallback(() => {
        searchLifecycleRef.current.invalidate();
        activeLocalSearchRequestIdRef.current = null;
        setIsLoading(false);
        setSearchError(null);
        setProgress(null);
    }, []);

    const clearSearchResults = useCallback(() => {
        setResults([]);
        setTotalCount(0);
        setHasMore(false);
        setSettledTerm(null);
        setSubmittedTerm('');
    }, []);

    // A new search started from the sticky console: bring the first results back under it without moving the field.
    const showFirstResults = useCallback(() => {
        const scroller = scrollRef.current;
        const anchor = consoleAnchorRef.current;
        if (scroller && anchor && scroller.scrollTop > anchor.offsetTop) scroller.scrollTop = anchor.offsetTop;
    }, []);

    // Same phase as the search effect below, and declared before it: when the manga changes, the previous search is
    // dropped first and the new one starts after. As a passive effect it would run later and cancel the new search.
    // It also rearms the first search, which React's development mode starts twice.
    useLayoutEffect(() => {
        isFirstRun.current = true;
        autoSemanticSearchRef.current = startsSemanticSearch;
        return () => {
            searchLifecycleRef.current.invalidate();
            activeLocalSearchRequestIdRef.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mangaSlug]);

    // Persistence Effect
    useEffect(() => {
        if (!ready) return;
        const state = {
            query, submittedTerm, settledTerm, results, totalCount, page, hasMore, searchMode, localOnly,
            ocrExtractedBubbles, ocrProvider, ocrHasSearched,
            selectedCharacters, selectedArc, selectedTome
        };
        try {
            sessionStorage.setItem(`search_state_${mangaSlug}`, JSON.stringify(state));
        } catch {
            // Storage is full or blocked: the search works, it is only not restored later.
        }
    }, [ready, query, submittedTerm, settledTerm, results, totalCount, page, hasMore, searchMode, localOnly, ocrExtractedBubbles, ocrProvider, ocrHasSearched, selectedCharacters, selectedArc, selectedTome, mangaSlug]);

    useEffect(() => {
        if (!ready) return;
        const next = buildSearchParams({ query: submittedTerm, mode: searchMode, tome: selectedTome });
        if (next !== searchParams.toString()) {
            window.history.replaceState(null, '', next ? `?${next}` : window.location.pathname);
        }
    }, [ready, submittedTerm, searchMode, selectedTome, searchParams]);

    useEffect(() => {
        return () => {
            if (ocrImagePreviewUrl) URL.revokeObjectURL(ocrImagePreviewUrl);
        };
    }, [ocrImagePreviewUrl]);

    useEffect(() => {
        const handleProgress = (event) => {
            const requestId = activeLocalSearchRequestIdRef.current;
            if (!requestId || !searchLifecycleRef.current.isCurrent(requestId)) return;
            const percentage = Math.round(event.detail?.progress || 0);
            setLocalModelStatus(`Chargement de F2LLM · ${percentage} %`);
            setProgress(percentage / 100);
        };

        window.addEventListener('f2llm-progress', handleProgress);
        return () => window.removeEventListener('f2llm-progress', handleProgress);
    }, []);

    useEffect(() => {
        if (!ready) return;
        if (inputRef.current) inputRef.current.focus();
        const controller = new AbortController();

        const fetchMetadata = async () => {
            try {
                const [metadataRes, tomesRes] = await Promise.all([
                    getMetadataSuggestions(mangaSlug, { signal: controller.signal }),
                    getTomes(mangaSlug, { signal: controller.signal })
                ]);
                if (controller.signal.aborted) return;
                setCharacterSuggestions(metadataRes.data.characters || []);
                setArcSuggestions(metadataRes.data.arcs || []);
                setTomes(tomesRes.data || []);
            } catch (err) {
                if (!isAbortError(err, controller.signal)) {
                    console.error('Erreur chargement metadata:', err);
                }
            }
        };
        fetchMetadata();
        return () => controller.abort();
    }, [mangaSlug, ready]);

    // A layout effect, so the search starts before the browser paints the frame in between (no flash of the idle guide).
    useLayoutEffect(() => {
        if (!ready) return;
        if (useSemantic) {
            if (autoSemanticSearchRef.current && debouncedQuery.trim().length >= 2) {
                autoSemanticSearchRef.current = false;
                setPage(1);
                fetchResults(debouncedQuery, 1, true);
            }
            return;
        }
        if (useOcrSearch) return;

        if (isFirstRun.current) {
            isFirstRun.current = false;
            // Si on a déjà des résultats restaurés, on ne déclenche pas la recherche initiale
            if (results.length > 0) return;
        }

        if (debouncedQuery.trim().length >= 2) {
            // Must happen before paint, in the same pass that starts the search.
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setPage(1);
            fetchResults(debouncedQuery, 1, true);
        } else {
            searchLifecycleRef.current.invalidate();
            setIsLoading(false);
            clearSearchResults();
        }
    }, [ready, mangaSlug, debouncedQuery, useSemantic, useOcrSearch, selectedCharacters, selectedArc, selectedTome]);

    const getActiveFilters = () => ({
        characters: selectedCharacters,
        arc: selectedArc !== 'all' ? selectedArc : '',
        tome: selectedTome !== 'all' ? selectedTome : ''
    });

    const normalizeOcrBubbles = (bubbles) => (Array.isArray(bubbles) ? bubbles : [])
        .map((bubble) => {
            const content = String(bubble?.content || bubble?.text || bubble?.texte_propose || '').trim();
            const bbox = bubble?.bbox || bubble?.pos || null;
            return content ? { content, bbox } : null;
        })
        .filter(Boolean);

    const loadScanModel = async (request, name, size, load) => {
        throwIfAborted(request.signal);
        searchLifecycleRef.current.commit(request.requestId, () => {
            setOcrStatus(`Chargement : ${name} (${size})…`);
        });
        try {
            await abortable(load(), request.signal);
        } catch (error) {
            if (isAbortError(error, request.signal)) throw error;
            throw localFailure(`Le chargement a échoué (${name})`, error);
        }
    };

    const extractOcrBubblesFromImage = async (imageFile, request) => {
        if (!imageFile) throw new Error("Image manquante.");

        await loadScanModel(request, 'détecteur de bulles', DETECTION_DOWNLOAD_LABEL, async () => loadDetectionModel());
        searchLifecycleRef.current.commit(request.requestId, () => {
            setOcrStatus("Détection des bulles…");
        });
        const boxes = await detectBubbles(imageFile, { signal: request.signal });
        throwIfAborted(request.signal);
        if (!boxes?.length) {
            throw new Error("Aucune bulle détectée dans cette image.");
        }

        await loadScanModel(request, OCR_MODELS[OCR_SEARCH_MODEL_KEY].name, OCR_MODELS[OCR_SEARCH_MODEL_KEY].size, async () => loadOcrModel(OCR_SEARCH_MODEL_KEY));
        const pageBitmap = await createImageBitmap(imageFile);
        const bubbles = [];

        try {
            throwIfAborted(request.signal);
            for (let index = 0; index < boxes.length; index += 1) {
                throwIfAborted(request.signal);
                const bbox = clampDetectedBox(boxes[index], pageBitmap.width, pageBitmap.height);
                if (bbox.w <= 0 || bbox.h <= 0) continue;

                searchLifecycleRef.current.commit(request.requestId, () => {
                    setOcrStatus(`Lecture des bulles · ${index + 1} / ${boxes.length}`);
                    setProgress(index / boxes.length);
                });
                const crop = await createImageBitmap(pageBitmap, bbox.x, bbox.y, bbox.w, bbox.h);
                throwIfAborted(request.signal);
                const result = await runOcr(OCR_SEARCH_MODEL_KEY, crop, { signal: request.signal });
                throwIfAborted(request.signal);
                const content = String(result?.text || '').trim();
                if (!content) continue;

                bubbles.push({
                    content,
                    bbox,
                    score: boxes[index]?.score || boxes[index]?.conf || null,
                    lineCount: result?.lineCount || null,
                });
            }
        } finally {
            pageBitmap.close?.();
        }

        return {
            provider: OCR_SEARCH_PROVIDER,
            bubbles: normalizeOcrBubbles(bubbles),
            rawText: bubbles.map(bubble => bubble.content).join('\n'),
        };
    };

    const loadOcrImageFile = useCallback((file) => {
        if (!file) return;
        if (!file.type.startsWith('image/')) {
            toast.error("Image invalide.");
            return;
        }

        invalidateActiveSearch();
        if (ocrImagePreviewUrl) URL.revokeObjectURL(ocrImagePreviewUrl);
        setOcrImageFile(file);
        setOcrImagePreviewUrl(URL.createObjectURL(file));
        setOcrExtractedBubbles([]);
        setOcrProvider(null);
        setOcrStatus('');
        setOcrHasSearched(false);
        clearSearchResults();
    }, [clearSearchResults, invalidateActiveSearch, ocrImagePreviewUrl]);

    const clearOcrImage = () => {
        invalidateActiveSearch();
        if (ocrImagePreviewUrl) URL.revokeObjectURL(ocrImagePreviewUrl);
        setOcrImageFile(null);
        setOcrImagePreviewUrl(null);
        setOcrExtractedBubbles([]);
        setOcrProvider(null);
        setOcrStatus('');
        setOcrHasSearched(false);
        clearSearchResults();
    };

    // In visual mode the whole page takes an image, pasted or dropped. Without this, a drop next to the field would navigate away to the file.
    useEffect(() => {
        if (!useOcrSearch) return;

        const handlePaste = (event) => {
            const items = Array.from(event.clipboardData?.items || []);
            const imageItem = items.find(item => item.type?.startsWith('image/'));
            const file = imageItem?.getAsFile();
            if (!file) return;

            event.preventDefault();
            loadOcrImageFile(file);
        };
        const carriesFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
        const handleDragOver = (event) => {
            if (!carriesFiles(event)) return;
            event.preventDefault();
            setIsDraggingImage(true);
        };
        const handleDragLeave = (event) => {
            if (!event.relatedTarget) setIsDraggingImage(false);
        };
        const handleDrop = (event) => {
            if (!carriesFiles(event)) return;
            event.preventDefault();
            setIsDraggingImage(false);
            loadOcrImageFile(event.dataTransfer.files?.[0]);
        };

        window.addEventListener('paste', handlePaste);
        window.addEventListener('dragover', handleDragOver);
        window.addEventListener('dragleave', handleDragLeave);
        window.addEventListener('drop', handleDrop);
        return () => {
            window.removeEventListener('paste', handlePaste);
            window.removeEventListener('dragover', handleDragOver);
            window.removeEventListener('dragleave', handleDragLeave);
            window.removeEventListener('drop', handleDrop);
            setIsDraggingImage(false);
        };
    }, [useOcrSearch, loadOcrImageFile]);

    const runOcrSearch = async (pageToFetch = 1, isNewSearch = true) => {
        if (!ocrImageFile && (!ocrExtractedBubbles || ocrExtractedBubbles.length === 0)) {
            toast.error("Ajoutez une image pour lancer la recherche OCR.");
            return;
        }

        activeLocalSearchRequestIdRef.current = null;
        const request = searchLifecycleRef.current.begin();
        setIsLoading(true);
        setSearchError(null);
        setProgress(null);
        if (isNewSearch) {
            setResults([]);
            showFirstResults();
        }

        try {
            let extracted = {
                provider: ocrProvider === OCR_SEARCH_PROVIDER ? ocrProvider : OCR_SEARCH_PROVIDER,
                bubbles: ocrExtractedBubbles,
                rawText: ocrExtractedBubbles.map(bubble => bubble.content).join('\n'),
            };

            if (ocrImageFile && (isNewSearch || !extracted.bubbles?.length)) {
                extracted = await extractOcrBubblesFromImage(ocrImageFile, request);
                throwIfAborted(request.signal);
                if (!extracted.bubbles.length) {
                    throw new Error("Aucune bulle lisible détectée dans l’image.");
                }
                searchLifecycleRef.current.commit(request.requestId, () => {
                    setOcrExtractedBubbles(extracted.bubbles);
                    setOcrProvider(extracted.provider);
                });
            }

            searchLifecycleRef.current.commit(request.requestId, () => {
                setOcrStatus("Recherche de la page…");
                setProgress(1);
            });
            const response = await searchOcrPageMatch({
                bubbles: extracted.bubbles,
                page: pageToFetch,
                limit: OCR_RESULTS_LIMIT,
                filters: getActiveFilters(),
                provider: extracted.provider,
                rawText: extracted.rawText,
                signal: request.signal,
            });
            throwIfAborted(request.signal);

            const newResults = (response.data.results || []).slice(0, OCR_RESULTS_LIMIT);
            const total = response.data.totalCount || 0;

            searchLifecycleRef.current.commit(request.requestId, () => {
                setResults(prev => isNewSearch ? newResults : [...prev, ...newResults]);
                setTotalCount(newResults.length);
                setHasMore(false);
                setOcrHasSearched(true);
                setOcrStatus(`${extracted.bubbles.length} bulles lues · ${newResults.length} meilleures pages sur ${total} classées`);
            });
        } catch (err) {
            if (searchLifecycleRef.current.isCurrent(request.requestId) && !isAbortError(err, request.signal)) {
                const message = err?.response || err?.code === 'ERR_NETWORK' ? getSearchErrorMessage(err) : err?.message || 'La recherche par image a échoué.';
                toast.error(message);
                setOcrStatus(message);
                setSearchError(message);
            }
        } finally {
            if (searchLifecycleRef.current.commit(request.requestId, () => { setIsLoading(false); setProgress(null); })) {
                searchLifecycleRef.current.finish(request.requestId);
            }
        }
    };

    const handleManualSearch = () => {
        if (useOcrSearch) {
            setPage(1);
            runOcrSearch(1, true);
            return;
        }
        if (query.trim().length < 2) return;
        setPage(1);
        fetchResults(query, 1, true);
    };

    async function fetchResults(searchTerm, pageToFetch, isNewSearch) {
        activeLocalSearchRequestIdRef.current = null;
        const request = searchLifecycleRef.current.begin();

        setIsLoading(true);
        setSearchError(null);
        setProgress(null);
        if (isNewSearch) {
            setSubmittedTerm(searchTerm.trim());
            setResults([]);
            showFirstResults();
        }

        try {
            const filters = getActiveFilters();
            let response;
            if (useSemantic && localOnly) {
                activeLocalSearchRequestIdRef.current = request.requestId;
                searchLifecycleRef.current.commit(request.requestId, () => {
                    setLocalModelStatus('Préparation de F2LLM…');
                });
                const embedding = await generateF2llmBrowserQueryEmbedding(searchTerm, {
                    signal: request.signal,
                }).catch((error) => {
                    if (isAbortError(error, request.signal)) throw error;
                    throw localFailure('Le calcul local a échoué', error);
                });
                throwIfAborted(request.signal);
                searchLifecycleRef.current.commit(request.requestId, () => {
                    setLocalModelStatus('F2LLM prêt');
                    setProgress(null);
                });
                response = await searchF2llmLocal({
                    query: searchTerm,
                    embedding,
                    page: pageToFetch,
                    limit: RESULTS_PER_PAGE,
                    filters,
                    signal: request.signal,
                });
            } else {
                response = await searchBubbles(
                    searchTerm,
                    pageToFetch,
                    RESULTS_PER_PAGE,
                    useSemantic ? 'semantic' : 'keyword',
                    filters,
                    useSemantic && !localOnly,
                    false,
                    { signal: request.signal }
                );
            }
            throwIfAborted(request.signal);

            const newResults = response.data.results || [];
            const total = response.data.totalCount || 0;

            searchLifecycleRef.current.commit(request.requestId, () => {
                setResults(prev => isNewSearch ? newResults : [...prev, ...newResults]);
                setSettledTerm(searchTerm.trim());

                setIsPartial(response.data.partial === true);
                setTotalCount(total);
                setHasMore((isNewSearch ? 0 : results.length) + newResults.length < total);
            });
        } catch (err) {
            if (searchLifecycleRef.current.isCurrent(request.requestId) && !isAbortError(err, request.signal)) {
                console.error("Erreur recherche", err);
                setSearchError(getSearchErrorMessage(err));
            }
        } finally {
            if (searchLifecycleRef.current.commit(request.requestId, () => { setIsLoading(false); setProgress(null); })) {
                activeLocalSearchRequestIdRef.current = null;
                searchLifecycleRef.current.finish(request.requestId);
            }
        }
    }

    const loadMore = () => {
        const nextPage = page + 1;
        setPage(nextPage);
        if (useOcrSearch) {
            runOcrSearch(nextPage, false);
            return;
        }
        fetchResults(query, nextPage, false);
    };

    const handleSearchModeChange = (value) => {
        invalidateActiveSearch();
        setSearchMode(value);
        setPage(1);
        clearSearchResults();
        setOcrHasSearched(false);
        setOcrStatus('');
    };

    const cancelScan = () => {
        invalidateActiveSearch();
        setOcrStatus('');
    };

    const handleExample = (label) => {
        setQuery(label);
        setPage(1);
        fetchResults(label, 1, true);
    };

    // "Rechercher par concept" keeps the query and runs it in semantic mode, through the search effect.
    const handleTrySemantic = () => {
        autoSemanticSearchRef.current = true;
        handleSearchModeChange('semantic');
    };

    const handleLocalOnlyChange = (checked) => {
        invalidateActiveSearch();
        setLocalOnly(checked);
        setPage(1);
        clearSearchResults();
    };

    const handleQueryChange = (event) => {
        invalidateActiveSearch();
        const value = event.target.value;
        setQuery(value);
        if (value.trim().length < 2) clearSearchResults();
    };

    const handleClearQuery = () => {
        invalidateActiveSearch();
        setQuery('');
        setPage(1);
        clearSearchResults();
        inputRef.current?.focus();
    };

    const applyFilters = (update) => {
        // Keyword search follows the filters by itself; a semantic answer is asked again when one was on screen.
        autoSemanticSearchRef.current = useSemantic && Boolean(submittedTerm);
        invalidateActiveSearch();
        update();
        setPage(1);
        clearSearchResults();
        setOcrHasSearched(false);
        setOcrStatus('');
    };

    const resetFilters = () => applyFilters(() => {
        setSelectedCharacters([]);
        setSelectedArc('all');
        setSelectedTome('all');
    });

    const mode = getSearchMode(searchMode);
    const firstOcrMatch = results[0]?.ocr?.matches?.[0] || null;
    const topOcrResult = useOcrSearch && firstOcrMatch?.query_index === 0 && firstOcrMatch?.score >= 0.85 ? results[0] : null;

    const trimmedQuery = query.trim();
    // Keyword search follows the field, so a query the debounce has not released yet is already a search in progress.
    const isDebouncing = searchMode === 'keyword' && trimmedQuery.length >= 2 && query !== debouncedQuery;
    const hasAnswer = useOcrSearch ? ocrHasSearched : trimmedQuery.length >= 2 && settledTerm === trimmedQuery;
    const view = results.length > 0 ? 'results'
        : isLoading || isDebouncing ? 'loading'
            : searchError ? 'error'
                : hasAnswer ? 'empty' : 'idle';

    return (
        <div ref={scrollRef} style={mode.theme} className="h-full min-h-0 w-full overflow-x-hidden overflow-y-auto overscroll-y-contain [scrollbar-gutter:stable_both-edges]">
            <div className="relative isolate pb-16">
                <SearchBackdrop modeId={mode.id} />
                <SearchHero mode={mode} />
                <SearchModeSwitch value={mode.id} onChange={handleSearchModeChange} />

                <div ref={consoleAnchorRef} aria-hidden="true" className="h-4" />
                <div className="z-20 md:sticky md:top-0">
                    <SearchConsole
                        mode={mode}
                        query={query}
                        inputRef={inputRef}
                        onQueryChange={handleQueryChange}
                        onClearQuery={handleClearQuery}
                        onSubmit={handleManualSearch}
                        isLoading={isLoading}
                        progress={isLoading ? progress : null}
                        placeholder={getSearchPlaceholder(mode, mangaSlug)}
                        localSearchEnabled={LOCAL_SEARCH_ENABLED}
                        localOnly={localOnly}
                        onLocalOnlyChange={handleLocalOnlyChange}
                        localModelStatus={localModelStatus}
                        image={{
                            fileName: ocrImageFile?.name,
                            previewUrl: ocrImagePreviewUrl,
                            bubbleCount: ocrExtractedBubbles.length,
                            status: ocrStatus,
                            hasError: Boolean(searchError),
                            isDragging: isDraggingImage,
                            onPick: loadOcrImageFile,
                            onClear: clearOcrImage,
                        }}
                        filters={{
                            tomes,
                            selectedTome,
                            onTomeChange: value => applyFilters(() => setSelectedTome(value)),
                            arcs: arcSuggestions,
                            selectedArc,
                            onArcChange: value => applyFilters(() => setSelectedArc(value)),
                            characters: characterSuggestions,
                            selectedCharacters,
                            onCharactersChange: updater => applyFilters(() => setSelectedCharacters(updater)),
                            onReset: resetFilters,
                        }}
                    />
                </div>

                <SearchResults
                    view={view}
                    mode={mode}
                    mangaSlug={mangaSlug}
                    results={results}
                    totalCount={totalCount}
                    term={settledTerm}
                    topOcrResult={topOcrResult}
                    isLoadingMore={isLoading}
                    isPartial={useSemantic && isPartial}
                    isStale={isDebouncing}
                    hasMore={hasMore}
                    onLoadMore={loadMore}
                    error={searchError}
                    onRetry={handleManualSearch}
                    onTrySemantic={handleTrySemantic}
                    examples={useSemantic ? SEMANTIC_EXAMPLES[mangaSlug] || [] : []}
                    onExample={handleExample}
                    scan={{ status: ocrStatus, progress, bubbleCount: ocrExtractedBubbles.length, onCancel: cancelScan }}
                />
            </div>
        </div>
    );
}
