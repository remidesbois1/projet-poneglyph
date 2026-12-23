import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sharedPrompts from '@poneglyph/shared/llm-prompts.json';
import { TauriLocalOcrProvider, useTauriLocalOcrContext } from '@/context/TauriLocalOcrContext';
import { cachePromptContents } from '@/lib/promptConfig';
import * as desktopShell from '@/lib/desktopShell';
import { toast } from 'sonner';
import { useTauriLocalOcr } from './useTauriLocalOcr';

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn(() => true) }));
vi.mock('@tauri-apps/api/core', () => tauri);
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const TRAINING_PROMPTS = Object.fromEntries(sharedPrompts.map(({ key, content }) => [key, content.trim()]));
const MODEL_KEYS = ['bbox', 'base', 'surya', 'surya_bbox'];
const LOADED = { installed: true, loaded: true, loading: false, ready: true, error: null, integrity_error: null, download: { active: false } };

/** Arguments each command requires in the published 1.0.1 app (all of them are mandatory there). */
const COMMANDS_1_0_1 = {
    healthcheck_local_backend: [],
    load_local_model: [],
    download_local_model: [],
    run_local_ocr: ['image_bytes_base64', 'prompt'],
    run_local_text_ocr: ['image_bytes_base64', 'prompt'],
    run_local_surya_ocr: ['image_bytes_base64', 'prompt'],
};

let server;

/** Stands for the installed app: refuses unknown commands and missing arguments like Tauri does. */
function installApp({ commands = COMMANDS_1_0_1, handlers = {} } = {}) {
    server = { calls: [], health: { ok: true, models: Object.fromEntries(MODEL_KEYS.map(key => [key, { ...LOADED }])) } };
    tauri.invoke.mockImplementation(async (command, args = {}) => {
        server.calls.push([command, args]);
        if (!(command in commands)) throw `${command} not allowed. Command not found`;
        for (const name of commands[command]) {
            if (typeof args[name] !== 'string') throw `invalid args \`${name}\` for command \`${command}\``;
        }
        if (handlers[command]) return handlers[command](args);
        if (command === 'healthcheck_local_backend') return structuredClone(server.health);
        if (command === 'load_local_model') return structuredClone(server.health.models[args.model_key]);
        if (command === 'run_local_ocr') return { bubbles: [{ content: 'Oui', bbox: [0, 0, 10, 10] }], raw_text: 'Oui [0,0,10,10]' };
        return { text: 'Oui', raw_text: 'Oui' };
    });
}

const NEW_APP = {
    ...COMMANDS_1_0_1,
    get_desktop_info: [],
    unload_local_ocr_models: [],
};
const newAppHandlers = { get_desktop_info: () => ({ app_version: '1.1.0', protocol_version: 2, local_origin_enabled: false }) };

const callsTo = command => server.calls.filter(([name]) => name === command).map(([, args]) => args);
const crop = () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });

async function renderLocalOcr() {
    const hook = renderHook(() => useTauriLocalOcr());
    await waitFor(() => expect(hook.result.current.localConnectionState.status).not.toBe('checking'));
    return hook;
}

beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    tauri.isTauri.mockReturnValue(true);
    installApp();
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('prompts of the fine-tuned models', () => {
    it.each([
        ['LightOn bulle', 'runLocalTextOcrBlob', 'run_local_text_ocr', undefined, 'ocr_lighton_bubble'],
        ['Surya bulle', 'runLocalSuryaOcrBlob', 'run_local_surya_ocr', undefined, 'ocr_surya_bubble'],
        ['Surya page', 'runLocalSuryaBBoxOcrBlob', 'run_local_ocr', 'surya_bbox', 'ocr_page_bbox_training_lines'],
        // Trained on the image alone; 1.0.1 still requires the argument.
        ['LightOn page', 'runLocalOcrBlob', 'run_local_ocr', 'bbox', null],
    ])('%s receives its training prompt, whatever the editable prompts contain', async (_, action, command, modelKey, promptKey) => {
        cachePromptContents(Object.fromEntries(sharedPrompts.map(({ key }) => [key, `edited in the admin: ${key}`])));
        const { result } = await renderLocalOcr();
        await act(() => result.current[action](crop()));
        expect(callsTo(command)).toEqual([{
            image_bytes_base64: 'AQID',
            prompt: promptKey ? TRAINING_PROMPTS[promptKey] : '',
            ...(modelKey && { model_key: modelKey }),
        }]);
    });

    it('lets the batch freeze its own prompt', async () => {
        const { result } = await renderLocalOcr();
        await act(() => result.current.runLocalTextOcrBlob(crop(), { prompt: 'frozen' }));
        expect(callsTo('run_local_text_ocr')[0].prompt).toBe('frozen');
    });

    it('reports a page answer in which no bubble can be read, but accepts an empty page', async () => {
        let answer = { bubbles: [], raw_text: '{"bubbles": [{"content": "Oui"}]}' };
        installApp({ handlers: { run_local_ocr: () => answer } });
        const { result } = await renderLocalOcr();
        await act(() => expect(result.current.runLocalSuryaBBoxOcrBlob(crop())).rejects.toThrow(/aucune bulle n’a pu être lue/));
        answer = { bubbles: [], raw_text: '' };
        await act(() => expect(result.current.runLocalSuryaBBoxOcrBlob(crop())).resolves.toEqual(answer));
    });
});

describe('model readiness', () => {
    it('keeps a loaded model usable after a failed inference, even with the 1.0.1 app', async () => {
        Object.assign(server.health.models.base, { ready: false, error: 'CUDA out of memory' });
        const { result } = await renderLocalOcr();
        expect(result.current.localTextModelStatus).toMatchObject({ ready: true, error: null, last_inference_error: 'CUDA out of memory' });
        expect(result.current.localHealth.models.base.ready).toBe(true);
    });

    it('does not call a model ready when it is absent, loading or corrupted', async () => {
        Object.assign(server.health.models.bbox, { loaded: false, ready: false });
        Object.assign(server.health.models.base, { loading: true, ready: false });
        Object.assign(server.health.models.surya, { ready: false, installed: false, integrity_error: 'SHA256 invalide', error: 'autre' });
        const { result } = await renderLocalOcr();
        expect(result.current.localModelStatus.ready).toBe(false);
        expect(result.current.localTextModelStatus.ready).toBe(false);
        expect(result.current.localSuryaModelStatus).toMatchObject({ ready: false, error: 'SHA256 invalide' });
        expect(result.current.localSuryaBBoxModelStatus.ready).toBe(true);
    });

    it('shows why the engine did not start on every model', async () => {
        const error = 'Aucun Python utilisable pour l’OCR local.';
        installApp({ handlers: { healthcheck_local_backend: () => ({ ok: false, error, models: null }) } });
        const { result } = await renderLocalOcr();
        expect(result.current.localConnectionState).toMatchObject({ status: 'degraded', lastError: error });
        expect(result.current.localSuryaModelStatus.error).toBe(error);
    });

    it('returns the load error instead of throwing', async () => {
        installApp({ handlers: { load_local_model: () => ({ ...LOADED, loaded: false, ready: false, error: 'Poids illisibles' }) } });
        const { result } = await renderLocalOcr();
        let status;
        await act(async () => { status = await result.current.loadLocalSuryaModel(); });
        expect(callsTo('load_local_model')).toEqual([{ model_key: 'surya' }]);
        expect(status.error).toBe('Poids illisibles');
        expect(result.current.isLoadingLocalSuryaModel).toBe(false);
    });
});

describe('diagnostics', () => {
    it('never overlap, even when the server is slow to answer', async () => {
        vi.useFakeTimers();
        let running = 0;
        let maxRunning = 0;
        installApp({
            handlers: {
                healthcheck_local_backend: async () => {
                    maxRunning = Math.max(maxRunning, ++running);
                    await new Promise(resolve => setTimeout(resolve, 20000));
                    running -= 1;
                    return server.health;
                },
            },
        });
        const { result, unmount } = renderHook(() => useTauriLocalOcr());
        await act(() => vi.advanceTimersByTimeAsync(1000));
        void result.current.refreshLocalDiagnostics();
        await act(() => vi.advanceTimersByTimeAsync(120000));
        expect(callsTo('healthcheck_local_backend').length).toBeGreaterThan(3);
        expect(maxRunning).toBe(1);

        unmount();
        await vi.advanceTimersByTimeAsync(30000);
        const afterUnmount = server.calls.length;
        await vi.advanceTimersByTimeAsync(60000);
        expect(server.calls.length).toBe(afterUnmount);
    });

    it('goes from reconnecting to offline when the calls keep failing', async () => {
        installApp({ handlers: { healthcheck_local_backend: () => { throw 'injoignable'; } } });
        const { result } = await renderLocalOcr();
        expect(result.current.localConnectionState).toMatchObject({ status: 'reconnecting', failureCount: 1 });
        await act(() => result.current.refreshLocalDiagnostics());
        await act(() => result.current.refreshLocalDiagnostics());
        expect(result.current.localConnectionState).toMatchObject({ status: 'offline', lastError: 'injoignable' });
    });

    it('stays unavailable in a browser', async () => {
        vi.useFakeTimers();
        tauri.isTauri.mockReturnValue(false);
        const { result } = renderHook(() => useTauriLocalOcr());
        await act(() => vi.advanceTimersByTimeAsync(3500));
        expect(result.current).toMatchObject({ isTauri: false, isCheckingLocalConnection: false, localConnectionState: { status: 'unavailable' } });
        await expect(result.current.runLocalOcrBlob(crop())).rejects.toThrow(/n’est pas détecté/);
        expect(tauri.invoke).not.toHaveBeenCalled();
    });
});

describe('downloads', () => {
    const start = () => ({ ok: true, started: true, download: { active: true } });

    async function startDownload() {
        vi.useFakeTimers();
        const { result } = renderHook(() => useTauriLocalOcr());
        await act(() => vi.advanceTimersByTimeAsync(100));
        let outcome;
        act(() => { result.current.downloadLocalTextModel().then(value => { outcome = value; }); });
        await act(() => vi.advanceTimersByTimeAsync(5000));
        expect(result.current).toMatchObject({ isDownloadingLocalTextModel: true, localTextDownloadProgress: 25 });
        expect(outcome).toBeUndefined();
        return { finish: async (download) => {
            server.health.models.base.download = download;
            await act(() => vi.advanceTimersByTimeAsync(5000));
            expect(result.current.isDownloadingLocalTextModel).toBe(false);
            return outcome;
        } };
    }

    beforeEach(() => {
        installApp({ handlers: { download_local_model: start } });
        server.health.models.base = { ...LOADED, installed: false, loaded: false, ready: false, download: { active: true, downloaded_bytes: 50, total_bytes: 200 } };
    });

    it('resolve once the files are installed, not when the transfer starts', async () => {
        const { finish } = await startDownload();
        await expect(finish({ active: false, ok: true })).resolves.toMatchObject({ ok: true });
    });

    it('return the reason of a failure', async () => {
        const { finish } = await startDownload();
        await expect(finish({ active: false, ok: false, error: 'Réseau coupé' })).resolves.toEqual({ ok: false, error: 'Réseau coupé' });
    });
});

describe('compatibility with the installed app', () => {
    it('releases one model or all of them on recent apps', async () => {
        installApp({ commands: NEW_APP, handlers: { ...newAppHandlers, unload_local_ocr_models: () => ({ ok: true }) } });
        const { result } = await renderLocalOcr();
        expect(result.current).toMatchObject({ canUnloadLocalModels: true, desktopInfo: { appVersion: '1.1.0', protocolVersion: 2 } });
        await act(async () => { await result.current.unloadLocalSuryaBBoxModel(); await result.current.unloadLocalOcrModels(); });
        expect(callsTo('unload_local_ocr_models')).toEqual([{ model_key: 'surya_bbox' }, {}]);
    });

    it('answers without throwing when 1.0.1 cannot release a model', async () => {
        const { result } = await renderLocalOcr();
        expect(result.current.canUnloadLocalModels).toBe(false);
        await act(async () => {
            const answer = await result.current.unloadLocalOcrModels();
            expect(answer).toEqual({ ok: false, error: expect.stringMatching(/Mettez l’application à jour/) });
        });
        expect(toast.error).not.toHaveBeenCalled();
    });

    it('blocks an app that the site no longer supports and says so', async () => {
        const message = 'Votre version n’est plus compatible.';
        vi.spyOn(desktopShell, 'getDesktopUpdateMessage').mockReturnValue(message);
        const { result } = await renderLocalOcr();
        expect(result.current.localConnectionState).toMatchObject({ status: 'unavailable', lastError: message });
        expect(toast.error).toHaveBeenCalledWith(message, expect.objectContaining({ id: 'desktop-update-required' }));
        await act(() => expect(result.current.runLocalTextOcrBlob(crop())).rejects.toThrow(message));
        expect(callsTo('run_local_text_ocr')).toEqual([]);
    });
});

describe('context', () => {
    it('offers the same fields with and without its provider', async () => {
        const outside = renderHook(() => useTauriLocalOcrContext()).result.current;
        const inside = renderHook(() => useTauriLocalOcrContext(), { wrapper: TauriLocalOcrProvider });
        await waitFor(() => expect(inside.result.current.isTauri).toBe(true));
        expect(Object.keys(outside).sort()).toEqual(Object.keys(inside.result.current).sort());
        await expect(outside.runLocalOcrBlob(crop())).rejects.toThrow(/indisponible/);
        await expect(outside.loadLocalModel()).resolves.toMatchObject({ ok: false });
    });
});
