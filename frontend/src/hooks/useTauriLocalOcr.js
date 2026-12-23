"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
    DESKTOP_RELEASES_URL,
    UNLOAD_DESKTOP_PROTOCOL,
    blobToBase64,
    getDesktopErrorMessage,
    getDesktopInfo,
    getDesktopUpdateMessage,
    invokeDesktopCommand,
    resolveDesktopInvoke,
} from '@/lib/desktopShell';
import { withOcrOperation } from '@/lib/ocrResourceOwnership';
import {
    INITIAL_MODEL_STATUS,
    LOCAL_OCR_MODELS,
    localModelActions,
    localModelFields,
    normalizeLocalModelStatus,
} from './useTauriLocalOcrModels';

const SHELL_DETECTION_MS = 3000;
const TRANSIENT_DIAGNOSTIC_GRACE_MS = 15000;
const BUSY_POLL_MS = 2000;
const IDLE_POLL_MS = 5000;
const UNAVAILABLE_MESSAGE = 'Poneglyph Desktop n’est pas détecté ou son moteur local est indisponible.';

const INITIAL_CONNECTION_STATE = {
    status: 'checking',
    failureCount: 0,
    lastOkAt: null,
    lastError: null,
};

const sleep = delay => new Promise(resolve => setTimeout(resolve, delay));
const statusesFor = createStatus => Object.fromEntries(LOCAL_OCR_MODELS.map(({ modelKey }) => [modelKey, createStatus(modelKey)]));
const failedStatuses = error => statusesFor(() => ({ ...INITIAL_MODEL_STATUS, error }));
const failedHealth = error => ({ ok: false, python_available: false, torch_available: false, cuda_available: null, device: null, error });

function createLocalOcrActions({ connect, refreshLocalDiagnostics, setBusy, setLocalError }) {
    const track = async (modelKey, operation, task) => {
        const setPending = pending => setBusy(previous => ({ ...previous, [modelKey]: { ...previous[modelKey], [operation]: pending } }));
        setPending(true);
        setLocalError(null);
        try {
            return await task();
        } catch (error) {
            const message = getDesktopErrorMessage(error);
            setLocalError(message);
            throw new Error(message, { cause: error });
        } finally {
            setPending(false);
        }
    };

    const requireInvoke = async () => {
        const { invoke, error } = await connect();
        if (!invoke) throw new Error(error);
        return invoke;
    };

    /** The app answers as soon as a download starts: follow it to its end. */
    const waitForDownload = async (modelKey) => {
        for (let misses = 0; misses < 3;) {
            await sleep(BUSY_POLL_MS);
            const { health } = await refreshLocalDiagnostics();
            const download = health.models?.[modelKey]?.download;
            if (!download) misses += 1;
            else if (download.active) misses = 0;
            else if (download.ok === false) throw new Error(download.error);
            else return;
        }
        throw new Error('Le moteur OCR local ne répond plus : le téléchargement reprendra au prochain essai.');
    };

    const createActions = ({ modelKey, model, run, runArgs, prompt, readsPage }) => {
        const args = { model_key: modelKey };
        return {
            download: () => track(modelKey, 'download', async () => {
                const invoke = await requireInvoke();
                const result = await invoke('download_local_model', args);
                await refreshLocalDiagnostics();
                if (!result?.ok) throw new Error(result?.error || `Téléchargement de ${model.name} impossible.`);
                if (result.download?.active) await waitForDownload(modelKey);
                return result;
            }).catch(error => ({ ok: false, error: error.message })),

            load: () => track(modelKey, 'load', async () => {
                const invoke = await requireInvoke();
                const status = normalizeLocalModelStatus(await invoke('load_local_model', args));
                await refreshLocalDiagnostics();
                if (status.error) throw new Error(status.error);
                return status;
            }).catch(error => ({ ...INITIAL_MODEL_STATUS, error: error.message })),

            run: (blob, options = {}) => track(modelKey, 'run', async () => {
                const invoke = await requireInvoke();
                const result = await invoke(run, {
                    image_bytes_base64: await blobToBase64(blob),
                    prompt: options.prompt ?? prompt,
                    ...runArgs,
                });
                if (readsPage && !result.bubbles?.length && result.raw_text?.trim()) {
                    throw new Error(`${model.name} a répondu, mais aucune bulle n’a pu être lue. Relancez la lecture ou choisissez un autre modèle.`);
                }
                return result;
            }),
        };
    };

    /**
     * Frees the memory of one model, or of all of them without a key. Apps older than
     * 1.1.0 cannot do it: they answer `{ ok: false, error }` and keep their models loaded.
     */
    const unload = async (modelKey) => {
        try {
            const result = await invokeDesktopCommand(await requireInvoke(), 'unload_local_ocr_models', modelKey ? { model_key: modelKey } : {});
            await refreshLocalDiagnostics();
            return result;
        } catch (error) {
            return { ok: false, error: getDesktopErrorMessage(error) };
        }
    };

    // Annotation and batch share the same engines: every heavy call declares its owner.
    return LOCAL_OCR_MODELS.reduce((fields, model) => {
        const { download, load, run } = createActions(model);
        return Object.assign(fields, localModelActions(model, {
            download,
            load: (options = {}) => withOcrOperation(options.owner, load),
            unload: (options = {}) => withOcrOperation(options.owner, () => unload(model.modelKey)),
            run: (blob, options = {}) => withOcrOperation(options.owner, () => run(blob, options)),
        }));
    }, {
        unloadLocalOcrModels: (options = {}) => withOcrOperation(options.owner, () => unload()),
    });
}

/**
 * Local OCR of the desktop app: diagnostics, model lifecycle and inference.
 * One `healthcheck_local_backend` call describes the server and its four models.
 */
export function useTauriLocalOcr() {
    const connection = useRef(null);
    const [isTauri, setIsTauri] = useState(false);
    const [isCheckingLocalConnection, setIsCheckingLocalConnection] = useState(true);
    const [desktopInfo, setDesktopInfo] = useState(null);
    const [statuses, setStatuses] = useState(() => statusesFor(() => INITIAL_MODEL_STATUS));
    const [busy, setBusy] = useState({});
    const [localHealth, setLocalHealth] = useState(null);
    const [localError, setLocalError] = useState(null);
    const [localConnectionState, setLocalConnectionState] = useState(INITIAL_CONNECTION_STATE);
    const failureCount = useRef(0);
    const lastOkAt = useRef(null);
    const pendingRefresh = useRef(null);

    /** Resolves with `{ invoke }`, or `{ error }` when this page cannot drive a local engine. */
    const connect = useCallback(() => {
        connection.current ??= (async () => {
            const invoke = await resolveDesktopInvoke({ waitMs: SHELL_DETECTION_MS });
            setIsTauri(Boolean(invoke));
            if (!invoke) return { error: UNAVAILABLE_MESSAGE };
            const info = await getDesktopInfo(invoke);
            setDesktopInfo(info);
            const updateMessage = getDesktopUpdateMessage(info);
            if (updateMessage) {
                toast.error(updateMessage, {
                    id: 'desktop-update-required',
                    duration: Infinity,
                    action: { label: 'Télécharger', onClick: () => window.open(DESKTOP_RELEASES_URL, '_blank', 'noopener') },
                });
                return { error: updateMessage };
            }
            return { invoke };
        })().catch(error => {
            connection.current = null;
            return { error: getDesktopErrorMessage(error) };
        }).finally(() => setIsCheckingLocalConnection(false));
        return connection.current;
    }, []);

    const markUnavailable = useCallback((message) => {
        const health = failedHealth(message);
        setLocalHealth(health);
        setStatuses(failedStatuses(message));
        setLocalError(message);
        setLocalConnectionState({ status: 'unavailable', failureCount: 0, lastOkAt: null, lastError: message });
        return { health };
    }, []);

    const markAnswered = useCallback((answer) => {
        failureCount.current = 0;
        lastOkAt.current = Date.now();
        const reported = answer.models || {};
        const nextStatuses = statusesFor(modelKey => (reported[modelKey]
            ? normalizeLocalModelStatus(reported[modelKey])
            : { ...INITIAL_MODEL_STATUS, error: answer.error || null }));
        const message = answer.error
            || Object.values(nextStatuses).map(status => status.error || status.download?.error).find(Boolean)
            || null;
        const health = answer.models ? { ...answer, models: nextStatuses } : answer;
        setLocalHealth(health);
        setStatuses(nextStatuses);
        setLocalError(message);
        setLocalConnectionState({ status: message ? 'degraded' : 'online', failureCount: 0, lastOkAt: lastOkAt.current, lastError: message });
        return { health };
    }, []);

    const markFailed = useCallback((message) => {
        failureCount.current += 1;
        const counters = { failureCount: failureCount.current, lastOkAt: lastOkAt.current, lastError: message };
        if (lastOkAt.current && Date.now() - lastOkAt.current < TRANSIENT_DIAGNOSTIC_GRACE_MS) {
            setLocalConnectionState(previous => ({ ...previous, ...counters }));
            return { health: failedHealth(message) };
        }
        const isTransient = failureCount.current <= 2;
        setLocalConnectionState({ status: isTransient ? 'reconnecting' : 'offline', ...counters });
        setLocalError(message);
        setLocalHealth(previous => (isTransient && previous ? previous : failedHealth(message)));
        setStatuses(previous => (isTransient
            ? statusesFor(modelKey => ({ ...previous[modelKey], error: message }))
            : failedStatuses(message)));
        return { health: failedHealth(message) };
    }, []);

    const readDiagnostics = useCallback(async () => {
        const { invoke, error } = await connect();
        if (!invoke) return markUnavailable(error);
        try {
            return markAnswered(await invoke('healthcheck_local_backend'));
        } catch (failure) {
            return markFailed(getDesktopErrorMessage(failure));
        }
    }, [connect, markAnswered, markFailed, markUnavailable]);

    /** Diagnostics never overlap: a call made during another one runs right after it. */
    const refreshLocalDiagnostics = useCallback(() => {
        const refresh = (pendingRefresh.current ?? Promise.resolve()).then(readDiagnostics);
        pendingRefresh.current = refresh;
        return refresh.finally(() => {
            if (pendingRefresh.current === refresh) pendingRefresh.current = null;
        });
    }, [readDiagnostics]);

    // The refs behind `connect` and `refreshLocalDiagnostics` are only read when an action runs.
    const actions = useMemo(
        // eslint-disable-next-line react-hooks/refs
        () => createLocalOcrActions({ connect, refreshLocalDiagnostics, setBusy, setLocalError }),
        [connect, refreshLocalDiagnostics],
    );

    const isWorking = LOCAL_OCR_MODELS.some(({ modelKey }) => (
        Object.values(busy[modelKey] || {}).some(Boolean) || statuses[modelKey].download?.active || statuses[modelKey].loading
    ));

    useEffect(() => {
        void refreshLocalDiagnostics();
    }, [refreshLocalDiagnostics]);

    useEffect(() => {
        if (!isTauri) return undefined;
        let timer;
        let stopped = false;
        const schedule = () => {
            timer = window.setTimeout(async () => {
                await refreshLocalDiagnostics();
                if (!stopped) schedule();
            }, isWorking ? BUSY_POLL_MS : IDLE_POLL_MS);
        };
        schedule();
        return () => {
            stopped = true;
            window.clearTimeout(timer);
        };
    }, [isTauri, isWorking, refreshLocalDiagnostics]);

    return {
        isTauri,
        isCheckingLocalConnection,
        desktopInfo,
        canUnloadLocalModels: Boolean(desktopInfo && desktopInfo.protocolVersion >= UNLOAD_DESKTOP_PROTOCOL),
        localHealth,
        localConnectionState,
        localError,
        refreshLocalDiagnostics,
        ...Object.assign({}, ...LOCAL_OCR_MODELS.map(model => localModelFields(model, statuses[model.modelKey], busy[model.modelKey]))),
        ...actions,
    };
}
