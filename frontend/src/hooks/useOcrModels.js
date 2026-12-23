"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useWorker } from '@/context/WorkerContext';
import { useTauriLocalOcrContext } from '@/context/TauriLocalOcrContext';
import { useAiModelConfig } from '@/hooks/useAiModelConfig';
import { canDownloadMissingLocalModel } from '@/components/localModelRecovery';
import { GOOGLE_API_KEY_STORAGE_KEY, readAiKey } from '@/lib/aiKeys';
import { getChatGptStatus, runChatGptPageOcr, subscribeToChatGptAuth } from '@/lib/chatGptDesktop';
import { generateDeepSeekOneShotBubbles } from '@/lib/deepseekClient';
import { getDeepSeekApiKey } from '@/lib/deepseekConfig';
import { generateOneShotBubbles } from '@/lib/geminiClient';
import { getMistralApiKey } from '@/lib/mistralConfig';
import { generateGlmOneShotBubbles } from '@/lib/mistralClient';
import { capitalizeOcrSentenceStarts } from '@/lib/ocr-utils';
import { DEFAULT_OCR_MODEL_KEYS, OCR_MODELS, getOcrModelLabel, getOcrModelName, isSelectableOcrModel } from '@/lib/ocrModels';
import { cropImage, cropImageBitmap } from '@/lib/utils';

/** TauriLocalOcrContext field names for each desktop model. */
const LOCAL_MODEL_FIELDS = Object.freeze({
    text: { status: 'localTextModelStatus', downloading: 'isDownloadingLocalTextModel', progress: 'localTextDownloadProgress', loading: 'isLoadingLocalTextModel', download: 'downloadLocalTextModel', load: 'loadLocalTextModel', run: 'runLocalTextOcrBlob' },
    surya: { status: 'localSuryaModelStatus', downloading: 'isDownloadingLocalSuryaModel', progress: 'localSuryaDownloadProgress', loading: 'isLoadingLocalSuryaModel', download: 'downloadLocalSuryaModel', load: 'loadLocalSuryaModel', run: 'runLocalSuryaOcrBlob' },
    bbox: { status: 'localModelStatus', downloading: 'isDownloadingLocalModel', progress: 'localDownloadProgress', loading: 'isLoadingLocalModel', download: 'downloadLocalModel', load: 'loadLocalModel', run: 'runLocalOcrBlob' },
    suryaBbox: { status: 'localSuryaBBoxModelStatus', downloading: 'isDownloadingLocalSuryaBBoxModel', progress: 'localSuryaBBoxDownloadProgress', loading: 'isLoadingLocalSuryaBBoxModel', download: 'downloadLocalSuryaBBoxModel', load: 'loadLocalSuryaBBoxModel', run: 'runLocalSuryaBBoxOcrBlob' },
});

const LOCAL_CONNECTION_ISSUES = Object.freeze({
    checking: 'Connexion au serveur local…',
    reconnecting: 'Reconnexion au serveur local…',
    offline: 'Serveur local hors ligne',
    unavailable: 'Serveur local indisponible',
});

const ACCESS_REQUIREMENTS = Object.freeze({
    gemini: { access: 'gemini', message: 'Clé Gemini requise' },
    deepseek: { access: 'deepseek', message: 'Clé DeepSeek requise' },
    mistral: { access: 'mistral', message: 'Clé Mistral requise' },
    chatgpt: { access: 'chatgpt', message: 'Connexion ChatGPT requise' },
});

function getLocalRuntime(local, localModel) {
    const fields = LOCAL_MODEL_FIELDS[localModel];
    return Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, local?.[field]]));
}

function getReadyLocalRuntime(local, model) {
    const runtime = getLocalRuntime(local, model.localModel);
    if (!runtime.status?.ready || !runtime.run) throw new Error('modèle non chargé.');
    return runtime;
}

function readKeyAccess() {
    return { gemini: Boolean(readAiKey(GOOGLE_API_KEY_STORAGE_KEY)), deepseek: Boolean(getDeepSeekApiKey()), mistral: Boolean(getMistralApiKey()) };
}

function readSelection(storageKey, selectableKeys) {
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey) ?? localStorage.getItem('selectedOcrModelKeys'));
        const valid = Array.isArray(saved) ? saved.filter(key => selectableKeys.includes(key)) : [];
        return valid.length ? valid : [...DEFAULT_OCR_MODEL_KEYS];
    } catch {
        return [...DEFAULT_OCR_MODEL_KEYS];
    }
}

/**
 * Readiness of one model: `ready`, `loading` (with `progress`), `load`, `download`,
 * `setup` (API key or account missing) or `unavailable` (local server unreachable).
 */
export function getOcrModelState(model, { modelStates, local, access }) {
    if (model.engine === 'onnx') {
        const state = modelStates?.[model.key];
        if (state?.status === 'ready') return { status: 'ready' };
        if (state?.status === 'loading') return { status: 'loading', progress: state.progress ?? 0, message: 'Téléchargement et préparation' };
        return { status: 'load', message: state?.status === 'error' ? state.error || 'Échec du chargement' : null };
    }
    if (model.engine === 'tauri') {
        const connectionIssue = LOCAL_CONNECTION_ISSUES[local?.localConnectionState?.status];
        if (connectionIssue) return { status: 'unavailable', message: connectionIssue };
        const runtime = getLocalRuntime(local, model.localModel);
        const status = runtime.status;
        const downloading = Boolean(runtime.downloading || status?.download?.active);
        if (downloading) {
            return { status: 'loading', progress: Number.isFinite(runtime.progress) ? runtime.progress : null, message: 'Téléchargement' };
        }
        if (runtime.loading || status?.loading) return { status: 'loading', progress: null, message: 'Chargement' };
        if (status?.ready) return { status: 'ready' };
        if (canDownloadMissingLocalModel(status, downloading)) return { status: 'download', message: status?.download?.error || null };
        return { status: 'load', message: status?.error || null };
    }
    const requirement = ACCESS_REQUIREMENTS[model.engine];
    if (requirement && !access[requirement.access]) return { status: 'setup', message: requirement.message };
    return { status: 'ready' };
}

/**
 * The editor's OCR models: availability, selection, readiness, preparation and execution.
 * Bubble and page models share one list; only the scope decides how they are run.
 */
export function useOcrModels({ isSandbox = false, allowPageModels = false } = {}) {
    const { modelStates, loadModel, unloadModel, runOcr } = useWorker();
    const local = useTauriLocalOcrContext();
    const aiModelConfig = useAiModelConfig();
    const [access, setAccess] = useState(() => ({ ...readKeyAccess(), chatgpt: false, chatgptAvailable: false }));
    const latestLocal = useRef(local);
    useEffect(() => {
        latestLocal.current = local;
    });
    const loadedKeys = useRef(new Set());

    // Browser models weigh up to 1.7 GB each: they leave memory with the editor.
    useEffect(() => {
        const keys = loadedKeys.current;
        return () => {
            for (const key of keys) unloadModel(key);
            keys.clear();
        };
    }, [unloadModel]);

    const selectionStorageKey = isSandbox ? 'sandboxSelectedOcrModelKeys' : 'selectedOcrModelKeys';
    const selectableKeys = useMemo(() => Object.values(OCR_MODELS)
        .filter(model => isSelectableOcrModel(model, isSandbox))
        .map(model => model.key), [isSandbox]);
    const [selectedOcrModelKeys, setSelectedOcrModelKeys] = useState(() => (
        typeof window === 'undefined' ? [...DEFAULT_OCR_MODEL_KEYS] : readSelection(selectionStorageKey, selectableKeys)
    ));

    const toggleOcrModel = useCallback((modelKey) => {
        if (!selectableKeys.includes(modelKey)) return;
        const selected = selectedOcrModelKeys.includes(modelKey);
        const next = selected
            ? selectedOcrModelKeys.filter(key => key !== modelKey)
            : [...selectedOcrModelKeys, modelKey];
        localStorage.setItem(selectionStorageKey, JSON.stringify(next));
        setSelectedOcrModelKeys(next);
        if (selected && loadedKeys.current.delete(modelKey)) unloadModel(modelKey);
    }, [selectableKeys, selectedOcrModelKeys, selectionStorageKey, unloadModel]);

    const mounted = useRef(false);
    const applyChatGptStatus = useCallback((status) => {
        if (!mounted.current) return;
        setAccess(previous => ({ ...previous, chatgptAvailable: Boolean(status?.available), chatgpt: Boolean(status?.available && status?.connected) }));
    }, []);

    /** Re-reads API keys and the ChatGPT session, e.g. after the API settings dialog closes. */
    const refreshModelAccess = useCallback(async () => {
        setAccess(previous => ({ ...previous, ...readKeyAccess() }));
        applyChatGptStatus(await getChatGptStatus());
    }, [applyChatGptStatus]);

    useEffect(() => {
        mounted.current = true;
        getChatGptStatus().then(applyChatGptStatus);
        const handleStorage = () => setAccess(previous => ({ ...previous, ...readKeyAccess() }));
        window.addEventListener('storage', handleStorage);
        const unsubscribe = subscribeToChatGptAuth(status => setAccess(previous => ({ ...previous, chatgptAvailable: true, chatgpt: Boolean(status?.connected) })));
        return () => {
            mounted.current = false;
            window.removeEventListener('storage', handleStorage);
            unsubscribe();
        };
    }, [applyChatGptStatus]);

    const models = useMemo(() => Object.values(OCR_MODELS)
        .filter(model => isSelectableOcrModel(model, isSandbox)
            && (model.scope === 'bubble' || allowPageModels)
            && (model.engine !== 'tauri' || local?.isTauri)
            && (model.engine !== 'chatgpt' || access.chatgptAvailable))
        .map(model => ({
            ...model,
            name: getOcrModelName(model, aiModelConfig),
            label: getOcrModelLabel(model, aiModelConfig),
            selected: selectedOcrModelKeys.includes(model.key),
            ...getOcrModelState(model, { modelStates, local, access }),
        })), [access, aiModelConfig, allowPageModels, isSandbox, local, modelStates, selectedOcrModelKeys]);

    const prepareSelectedModels = useCallback(() => {
        for (const model of models) {
            if (!model.selected || !['load', 'download'].includes(model.status)) continue;
            if (model.engine === 'onnx') {
                loadedKeys.current.add(model.key);
                loadModel(model.key);
                continue;
            }
            if (model.engine !== 'tauri') continue;
            const runtime = getLocalRuntime(local, model.localModel);
            const prepare = model.status === 'download' ? runtime.download : runtime.load;
            Promise.resolve(prepare?.()).then(result => {
                if (result?.ok === false || result?.error) toast.error(`${model.label} : ${result.error || 'préparation impossible.'}`);
            });
        }
    }, [loadModel, local, models]);

    /** Interrupts the browser downloads in progress. The parts already received stay cached. */
    const cancelModelLoading = useCallback(() => {
        for (const model of models) {
            if (model.engine !== 'onnx' || model.status !== 'loading') continue;
            loadedKeys.current.delete(model.key);
            unloadModel(model.key);
        }
    }, [models, unloadModel]);

    /** Reads one bubble crop. Resolves with the raw transcript. */
    const runBubbleModel = useCallback(async (model, image, area, { signal } = {}) => {
        switch (model.engine) {
            case 'onnx': {
                const data = await runOcr(model.key, await cropImageBitmap(image, area), { signal });
                return data.text || '';
            }
            case 'tauri': {
                const runtime = getReadyLocalRuntime(latestLocal.current, model);
                const result = await runtime.run(await cropImage(image, area));
                return result?.text || '';
            }
            default:
                throw new Error('lecture de bulle non prise en charge.');
        }
    }, [runOcr]);

    /**
     * Reads the whole page. Resolves with `[{ content, bbox }]`, `bbox` normalized to 0–1000.
     * `getPageJpeg` lets one pipeline run share a single page encoding across models.
     */
    const runPageModel = useCallback(async (model, image, { signal, getPageJpeg } = {}) => {
        const pageJpeg = () => (getPageJpeg ? getPageJpeg() : cropImage(image, { x: 0, y: 0, w: image.naturalWidth, h: image.naturalHeight }));
        let bubbles;
        switch (model.engine) {
            case 'onnx': {
                const data = await runOcr(model.key, await createImageBitmap(image), { signal });
                if (data.tokenLimit || data.invalidBlocks) {
                    toast.warning(`${model.label} : ${data.tokenLimit ? 'lecture tronquée, vérifiez les dernières bulles.' : 'zones invalides ignorées.'}`);
                }
                bubbles = data.bubbles;
                break;
            }
            case 'tauri': {
                const runtime = getReadyLocalRuntime(latestLocal.current, model);
                const result = await runtime.run(await pageJpeg());
                if (result?.error) throw new Error(result.error);
                bubbles = result?.bubbles;
                break;
            }
            case 'gemini': {
                const apiKey = readAiKey(GOOGLE_API_KEY_STORAGE_KEY);
                if (!apiKey) throw new Error('clé Gemini manquante.');
                try {
                    bubbles = (await generateOneShotBubbles(image, apiKey)).data;
                } catch (error) {
                    throw error?.message === 'QUOTA_EXCEEDED' ? new Error('quota Gemini dépassé.') : error;
                }
                break;
            }
            case 'chatgpt':
                bubbles = (await runChatGptPageOcr(await pageJpeg()))?.bubbles;
                break;
            case 'deepseek': {
                const apiKey = getDeepSeekApiKey();
                if (!apiKey) throw new Error('clé DeepSeek manquante.');
                bubbles = (await generateDeepSeekOneShotBubbles(image, apiKey, { signal })).data;
                break;
            }
            case 'mistral': {
                const apiKey = getMistralApiKey();
                if (!apiKey) throw new Error('clé Mistral manquante.');
                bubbles = (await generateGlmOneShotBubbles(image, apiKey, { signal })).data;
                break;
            }
            default:
                throw new Error('lecture de page non prise en charge.');
        }
        signal?.throwIfAborted();
        if (!Array.isArray(bubbles)) throw new Error('réponse invalide.');
        return bubbles.map(bubble => ({
            bbox: bubble.bbox,
            content: model.preserveTranscript ? String(bubble.content ?? '') : capitalizeOcrSentenceStarts(bubble.content),
        }));
    }, [runOcr]);

    return {
        models,
        selectedOcrModelKeys,
        toggleOcrModel,
        prepareSelectedModels,
        cancelModelLoading,
        refreshModelAccess,
        runBubbleModel,
        runPageModel,
    };
}
