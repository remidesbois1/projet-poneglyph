"use client";

import { useEffect, useRef, useState } from 'react';
import { getMetadataSuggestions, savePageDescription } from '@/lib/api';
import { GOOGLE_API_KEY_STORAGE_KEY, readAiKey } from '@/lib/aiKeys';
import { generatePageDescription } from '@/lib/geminiClient';
import { useManga } from '@/context/MangaContext';
import { useUnsavedWork } from '@/hooks/useUnsavedWork';
import { toast } from 'sonner';

const EMPTY_SUGGESTIONS = { arcs: [], characters: [] };

function toForm(description) {
    return {
        content: typeof description?.content === 'string' ? description.content : '',
        arc: typeof description?.metadata?.arc === 'string' ? description.metadata.arc : '',
        characters: Array.isArray(description?.metadata?.characters) ? description.metadata.characters : [],
    };
}

function toDescription({ content, arc, characters }) {
    return { content, metadata: { arc, characters } };
}

function parseDescription(source) {
    if (!source) return toForm(null);
    try {
        const parsed = JSON.parse(source);
        return toForm(typeof parsed === 'string' ? { content: parsed } : parsed);
    } catch {
        return toForm({ content: source });
    }
}

function parseJsonForm(value) {
    const parsed = JSON.parse(value);
    if (typeof parsed !== 'object' || parsed === null) throw new Error('Le JSON doit être un objet.');
    if (!parsed.metadata || typeof parsed.metadata !== 'object') throw new Error("L'objet doit contenir une clé 'metadata'.");
    return toForm(parsed);
}

function omit(record, key) {
    const next = { ...record };
    delete next[key];
    return next;
}

/**
 * Description form of the displayed page. Every piece of state is keyed by the
 * page it belongs to, so a slow answer or a draft can never reach another page.
 */
export function useAnnotationMetadata({
    page,
    setPage,
    imageRef,
    showDescModal,
    setShowDescModal,
    setShowApiKeyModal,
    onSaveDescription = null,
    onFetchSuggestions = null,
}) {
    // The sandbox runs outside any series.
    const seriesTitle = useManga()?.currentManga?.titre;
    const pageKey = page?.id == null ? null : String(page.id);
    const [drafts, setDrafts] = useState({});
    const [savedDescriptions, setSavedDescriptions] = useState({});
    const [jsonEdit, setJsonEdit] = useState(null);
    const [charEdit, setCharEdit] = useState(null);
    const [savingKey, setSavingKey] = useState(null);
    const [generatingKey, setGeneratingKey] = useState(null);
    const [suggestions, setSuggestions] = useState(EMPTY_SUGGESTIONS);
    const [tabMode, setTabModeState] = useState('form');

    const pageSource = typeof page?.description === 'string'
        ? page.description
        : page?.description ? JSON.stringify(page.description) : '';
    // The caller may keep serving a cached page that predates our own save.
    const saved = savedDescriptions[pageKey];
    const source = saved && saved.replaced === pageSource ? saved.value : pageSource;
    const savedForm = parseDescription(source);
    const formData = drafts[pageKey] ?? savedForm;
    const isDirty = Boolean(drafts[pageKey]) && JSON.stringify(drafts[pageKey]) !== JSON.stringify(savedForm);

    const confirmLeave = useUnsavedWork(isDirty || Object.keys(drafts).some((key) => key !== pageKey));

    const writeDraft = (key, value) => setDrafts((current) => ({ ...current, [key]: value }));
    const setFormData = (update) => {
        if (!pageKey) return;
        setDrafts((current) => {
            const previous = current[pageKey] ?? savedForm;
            return { ...current, [pageKey]: typeof update === 'function' ? update(previous) : update };
        });
    };

    const activeJsonEdit = jsonEdit?.pageKey === pageKey ? jsonEdit : null;
    const jsonInput = activeJsonEdit?.value ?? JSON.stringify(toDescription(formData), null, 4);
    const jsonError = activeJsonEdit?.error ?? null;
    const handleJsonChange = (event) => {
        const { value } = event.target;
        try {
            const nextForm = parseJsonForm(value);
            setJsonEdit({ pageKey, value, error: null });
            setFormData(nextForm);
        } catch (error) {
            setJsonEdit({ pageKey, value, error: error.message });
        }
    };
    const setTabMode = (mode) => {
        setJsonEdit(null);
        setTabModeState(mode);
    };

    const charInput = charEdit?.pageKey === pageKey ? charEdit.value : '';
    const setCharInput = (value) => setCharEdit({ pageKey, value });

    const fetchSuggestionsRef = useRef(onFetchSuggestions);
    useEffect(() => { fetchSuggestionsRef.current = onFetchSuggestions; });
    useEffect(() => {
        if (!showDescModal) return undefined;
        let active = true;
        (fetchSuggestionsRef.current ?? getMetadataSuggestions)()
            .then(({ data }) => { if (active) setSuggestions(data ?? EMPTY_SUGGESTIONS); })
            .catch((error) => console.error('Erreur suggestions:', error));
        return () => { active = false; };
    }, [showDescModal]);

    const currentKeyRef = useRef(pageKey);
    useEffect(() => { currentKeyRef.current = pageKey; }, [pageKey]);

    const handleSaveDescription = async () => {
        if (!pageKey || savingKey || jsonError) return;
        const target = { key: pageKey, id: page.id, form: formData, replaced: pageSource };
        const payload = toDescription(target.form);
        setSavingKey(target.key);
        try {
            const response = onSaveDescription
                ? await onSaveDescription(payload)
                : await savePageDescription(target.id, payload);
            const value = JSON.stringify(payload);
            setSavedDescriptions((current) => ({ ...current, [target.key]: { replaced: target.replaced, value } }));
            // Text typed while the request was running stays a draft.
            setDrafts((current) => (current[target.key] && current[target.key] !== target.form
                ? current : omit(current, target.key)));
            setPage((current) => (String(current?.id) === target.key ? { ...current, description: value } : current));
            if (currentKeyRef.current === target.key) setShowDescModal(false);
            if (response?.data?.missing_embeddings?.length) {
                toast.warning('Description enregistrée, mais son indexation est incomplète.', {
                    description: 'Un administrateur peut relancer le calcul des vecteurs depuis l’onglet IA.',
                });
            } else {
                toast.success('Description enregistrée.');
            }
        } catch (error) {
            console.error(error);
            toast.error(error?.response?.data?.error || 'La description n’a pas pu être enregistrée. Votre texte est conservé.');
        } finally {
            setSavingKey(null);
        }
    };

    const handleGenerateAI = async () => {
        if (!pageKey || generatingKey) return;
        const storedKey = readAiKey(GOOGLE_API_KEY_STORAGE_KEY);
        if (!storedKey) {
            setShowApiKeyModal(true);
            return;
        }
        const targetKey = pageKey;
        setGeneratingKey(targetKey);
        try {
            const { data } = await generatePageDescription(imageRef.current, storedKey, { seriesTitle });
            writeDraft(targetKey, toForm(data));
            setJsonEdit(null);
        } catch (error) {
            console.error('Erreur génération IA:', error);
            toast.error(error.message === 'QUOTA_EXCEEDED'
                ? 'Quota de l’API Gemini dépassé.'
                : 'Erreur lors de la génération par IA.');
        } finally {
            setGeneratingKey(null);
        }
    };

    return {
        formData,
        setFormData,
        suggestions,
        charInput,
        setCharInput,
        isDirty,
        confirmLeave,
        isSavingDesc: savingKey !== null,
        isGeneratingAI: generatingKey !== null,
        tabMode,
        setTabMode,
        jsonInput,
        jsonError,
        handleJsonChange,
        handleSaveDescription,
        handleGenerateAI,
    };
}
