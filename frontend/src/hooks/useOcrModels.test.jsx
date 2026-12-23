import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOcrModels } from './useOcrModels';
import { getChatGptStatus } from '@/lib/chatGptDesktop';
import { generateDeepSeekOneShotBubbles } from '@/lib/deepseekClient';
import { generateGlmOneShotBubbles } from '@/lib/mistralClient';
import { formatProviderModelName } from '@/lib/ocrModels';

const contexts = vi.hoisted(() => ({ worker: {}, tauri: {}, aiConfig: {} }));

vi.mock('@/context/WorkerContext', () => ({ useWorker: () => contexts.worker }));
vi.mock('@/context/TauriLocalOcrContext', () => ({ useTauriLocalOcrContext: () => contexts.tauri }));
vi.mock('@/hooks/useAiModelConfig', () => ({ useAiModelConfig: () => contexts.aiConfig }));
vi.mock('@/lib/chatGptDesktop', () => ({
    getChatGptStatus: vi.fn(async () => ({ available: false })),
    subscribeToChatGptAuth: () => () => {},
    runChatGptPageOcr: vi.fn(),
}));
vi.mock('@/lib/deepseekClient', () => ({ generateDeepSeekOneShotBubbles: vi.fn() }));
vi.mock('@/lib/mistralClient', () => ({ generateGlmOneShotBubbles: vi.fn() }));
vi.mock('@/lib/geminiClient', () => ({ generateOneShotBubbles: vi.fn() }));

const modelOf = (result, key) => result.current.models.find(model => model.key === key);
const keysOf = result => result.current.models.map(model => model.key);

async function renderModels(options) {
    const hook = renderHook(props => useOcrModels(props), { initialProps: options });
    await act(async () => {});
    return hook;
}

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    getChatGptStatus.mockImplementation(async () => ({ available: false }));
    contexts.worker = { modelStates: {}, loadModel: vi.fn(), unloadModel: vi.fn(), runOcr: vi.fn() };
    contexts.tauri = {};
    contexts.aiConfig = {};
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('local desktop models', () => {
    it('goes from download to load to ready and prepares with the matching action', async () => {
        localStorage.setItem('selectedOcrModelKeys', JSON.stringify(['lighton2BboxLocal']));
        const downloadLocalModel = vi.fn(async () => ({ ok: true }));
        const loadLocalModel = vi.fn(async () => ({}));
        const tauri = status => ({ isTauri: true, localConnectionState: { status: 'online' }, localModelStatus: status, downloadLocalModel, loadLocalModel });
        contexts.tauri = tauri({ installed: false });
        const { result, rerender } = await renderModels({ allowPageModels: true });

        expect(modelOf(result, 'lighton2BboxLocal').status).toBe('download');
        await act(async () => result.current.prepareSelectedModels());
        expect(downloadLocalModel).toHaveBeenCalledOnce();
        expect(loadLocalModel).not.toHaveBeenCalled();

        contexts.tauri = tauri({ installed: true });
        rerender({ allowPageModels: true });
        expect(modelOf(result, 'lighton2BboxLocal').status).toBe('load');
        await act(async () => result.current.prepareSelectedModels());
        expect(loadLocalModel).toHaveBeenCalledOnce();
        expect(downloadLocalModel).toHaveBeenCalledOnce();

        contexts.tauri = tauri({ installed: true, ready: true });
        rerender({ allowPageModels: true });
        expect(modelOf(result, 'lighton2BboxLocal').status).toBe('ready');
    });

    it('reports an offline local server and prepares nothing', async () => {
        localStorage.setItem('selectedOcrModelKeys', JSON.stringify(['lighton2BboxLocal']));
        const downloadLocalModel = vi.fn(async () => ({ ok: true }));
        const loadLocalModel = vi.fn(async () => ({}));
        contexts.tauri = { isTauri: true, localConnectionState: { status: 'offline' }, localModelStatus: { installed: false }, downloadLocalModel, loadLocalModel };
        const { result } = await renderModels({ allowPageModels: true });

        expect(modelOf(result, 'lighton2BboxLocal')).toMatchObject({ status: 'unavailable', message: 'Serveur local hors ligne' });
        await act(async () => result.current.prepareSelectedModels());
        expect(downloadLocalModel).not.toHaveBeenCalled();
        expect(loadLocalModel).not.toHaveBeenCalled();
    });
});

describe('model availability', () => {
    it('hides Gemini page reading in the sandbox but keeps the hosted page models', async () => {
        const { result } = await renderModels({ isSandbox: true, allowPageModels: true });
        const keys = keysOf(result);
        expect(keys).not.toContain('geminiPage');
        expect(keys).toEqual(expect.arrayContaining(['deepseekPage', 'glmPage']));
        expect(keys).not.toContain('deepseek');
    });

    it('hides every page model when page models are not allowed', async () => {
        contexts.tauri = { isTauri: true };
        getChatGptStatus.mockImplementation(async () => ({ available: true }));
        const { result } = await renderModels({ allowPageModels: false });
        expect(result.current.models.length).toBeGreaterThan(0);
        expect(result.current.models.filter(model => model.scope === 'page')).toEqual([]);
    });

    it('offers desktop models only inside Tauri', async () => {
        const { result: web } = await renderModels({ allowPageModels: true });
        expect(web.current.models.filter(model => model.engine === 'tauri')).toEqual([]);

        contexts.tauri = { isTauri: true };
        const { result: desktop } = await renderModels({ allowPageModels: true });
        expect(keysOf(desktop)).toEqual(expect.arrayContaining(['poneglyphLocal', 'suryaLocal', 'lighton2BboxLocal', 'suryaBboxLocal']));
    });

    it('offers ChatGPT page reading only once the desktop bridge reports it available', async () => {
        const { result: unavailable } = await renderModels({ allowPageModels: true });
        expect(keysOf(unavailable)).not.toContain('chatgptPage');

        getChatGptStatus.mockImplementation(async () => ({ available: true }));
        const { result } = await renderModels({ allowPageModels: true });
        await waitFor(() => expect(keysOf(result)).toContain('chatgptPage'));
        expect(modelOf(result, 'chatgptPage')).toMatchObject({ status: 'setup', message: 'Connexion ChatGPT requise' });
    });
});

describe('DeepSeek page model', () => {
    it('requires a key and never reaches the paid API without one', async () => {
        const { result } = await renderModels({ allowPageModels: true });
        const model = modelOf(result, 'deepseekPage');
        expect(model).toMatchObject({ status: 'setup', message: 'Clé DeepSeek requise' });
        await expect(result.current.runPageModel(model, { naturalWidth: 10, naturalHeight: 10 })).rejects.toThrow();
        expect(generateDeepSeekOneShotBubbles).not.toHaveBeenCalled();
    });
});

describe('GLM page model', () => {
    it('requires a Mistral key and never reaches the paid API without one', async () => {
        const { result } = await renderModels({ allowPageModels: true });
        const model = modelOf(result, 'glmPage');
        expect(model).toMatchObject({ status: 'setup', message: 'Clé Mistral requise' });
        await expect(result.current.runPageModel(model, { naturalWidth: 10, naturalHeight: 10 })).rejects.toThrow();
        expect(generateGlmOneShotBubbles).not.toHaveBeenCalled();
    });
});

describe('standardized model names', () => {
    it('names Gemini page reading after the configured provider model', async () => {
        contexts.aiConfig = { model_ocr: 'gemini-3.1-flash-lite' };
        const { result } = await renderModels({ allowPageModels: true });
        expect(modelOf(result, 'geminiPage')).toMatchObject({ name: 'Gemini 3.1 Flash Lite', label: 'Gemini 3.1 Flash Lite · Cloud' });
    });

    it('formats GPT model identifiers', () => {
        expect(formatProviderModelName('gpt-5.6-luna')).toBe('GPT-5.6 Luna');
    });
});

describe('browser models', () => {
    const bbox = [100, 200, 300, 400];

    function loadedModel(key, runOcr = vi.fn()) {
        contexts.worker = { ...contexts.worker, modelStates: { [key]: { status: 'ready' } }, runOcr };
        vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })));
        return runOcr;
    }

    it('returns the page bubbles with the transcript untouched', async () => {
        const runOcr = loadedModel('lighton3Webgpu', vi.fn(async () => ({ bubbles: [{ bbox, content: 'étonnant !' }] })));
        const { result } = await renderModels({ allowPageModels: true });
        const { signal } = new AbortController();
        const bubbles = await result.current.runPageModel(modelOf(result, 'lighton3Webgpu'), { naturalWidth: 10, naturalHeight: 10 }, { signal });
        expect(runOcr).toHaveBeenCalledWith('lighton3Webgpu', expect.anything(), { signal });
        expect(bubbles).toEqual([{ bbox, content: 'étonnant !' }]);
    });

    it('frees a model when it is deselected and the others when the editor closes', async () => {
        localStorage.setItem('selectedOcrModelKeys', JSON.stringify(['suryaWebgpu', 'falconWebgpu', 'indraBubble']));
        const { result, unmount } = await renderModels();
        act(() => result.current.prepareSelectedModels());
        expect(contexts.worker.loadModel).toHaveBeenCalledTimes(3);
        act(() => result.current.toggleOcrModel('suryaWebgpu'));
        expect(contexts.worker.unloadModel.mock.calls).toEqual([['suryaWebgpu']]);
        unmount();
        expect(contexts.worker.unloadModel.mock.calls.flat().sort()).toEqual(['falconWebgpu', 'indraBubble', 'suryaWebgpu']);
    });

    it('cancels only the models still loading', async () => {
        localStorage.setItem('selectedOcrModelKeys', JSON.stringify(['suryaWebgpu', 'indraBubble']));
        contexts.worker = { ...contexts.worker, modelStates: { suryaWebgpu: { status: 'loading', progress: 12 }, indraBubble: { status: 'ready' } } };
        const { result } = await renderModels();
        act(() => result.current.cancelModelLoading());
        expect(contexts.worker.unloadModel.mock.calls).toEqual([['suryaWebgpu']]);
    });

    it('falls back to the default model when a retired one was saved', async () => {
        localStorage.setItem('selectedOcrModelKeys', JSON.stringify(['ppocrv6Line']));
        const { result } = await renderModels();
        expect(result.current.selectedOcrModelKeys).toEqual(['indraBubble']);
        expect(keysOf(result)).not.toContain('ppocrv6Line');
    });
});
