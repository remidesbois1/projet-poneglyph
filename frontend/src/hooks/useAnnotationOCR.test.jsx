import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAnnotationOCR } from './useAnnotationOCR';
import { generateDeepSeekOneShotBubbles } from '@/lib/deepseekClient';
import { analyzeBubble } from '@/lib/geminiClient';
import { toast } from 'sonner';

const workerContext = vi.hoisted(() => ({ value: {} }));
vi.mock('@/lib/utils', async (importOriginal) => ({ ...await importOriginal(), cropImageBitmap: vi.fn(async () => ({ close: vi.fn() })) }));

vi.mock('@/context/WorkerContext', async (importOriginal) => ({
    ...await importOriginal(),
    useWorker: () => workerContext.value,
}));
vi.mock('@/context/TauriLocalOcrContext', () => ({ useTauriLocalOcrContext: () => ({}) }));
vi.mock('@/hooks/useAiModelConfig', () => ({ useAiModelConfig: () => aiModelConfig }));
vi.mock('@/lib/chatGptDesktop', () => ({
    getChatGptStatus: vi.fn(async () => ({ available: false })),
    subscribeToChatGptAuth: () => () => {},
    runChatGptPageOcr: vi.fn(),
}));
vi.mock('@/lib/deepseekClient', () => ({ generateDeepSeekOneShotBubbles: vi.fn() }));
vi.mock('@/lib/geminiClient', () => ({ analyzeBubble: vi.fn(), generateOneShotBubbles: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));

const aiModelConfig = {};

function editorProps(overrides = {}) {
    return { pageId: '1', imageRef: { current: {} },
        pendingAnnotation: { id: 'b1', x: 1, y: 2, w: 100, h: 120, texte_propose: 'Existing text' },
        setPendingAnnotation: vi.fn(), setIsSubmitting: vi.fn(), setLoadingText: vi.fn(),
        openEditor: vi.fn(), setShowApiKeyModal: vi.fn(),
        ...overrides,
    };
}

/** Loaded browser models answering with the given text. */
function browserModels(texts) {
    const runOcr = vi.fn(async (key) => ({ text: texts[key] }));
    const modelStates = Object.fromEntries(Object.keys(texts).map(key => [key, { status: 'ready' }]));
    workerContext.value = { modelStates, loadModel: vi.fn(), unloadModel: vi.fn(), runOcr };
    return runOcr;
}

/** The annotation the editor ends up showing, from the last updater given to `setPendingAnnotation`. */
function editedAnnotation(options) {
    return options.setPendingAnnotation.mock.lastCall[0](options.pendingAnnotation);
}

describe('sandbox OCR selection', () => {
    beforeEach(() => { localStorage.clear(); browserModels({}); });

    it('filters saved models the sandbox does not offer while retaining local selections', () => {
        localStorage.setItem('selectedOcrModelKeys', JSON.stringify(['geminiPage', 'suryaLocal']));
        const { result } = renderHook(() => useAnnotationOCR({ isSandbox: true }));
        expect(result.current.selectedOcrModelKeys).toEqual(['suryaLocal']);
        act(() => result.current.toggleOcrModel('geminiPage'));
        expect(result.current.selectedOcrModelKeys).toEqual(['suryaLocal']);
        act(() => result.current.toggleOcrModel('indraBubble'));
        expect(JSON.parse(localStorage.getItem('selectedOcrModelKeys'))).toEqual(['geminiPage', 'suryaLocal']);
        expect(JSON.parse(localStorage.getItem('sandboxSelectedOcrModelKeys'))).toEqual(['suryaLocal', 'indraBubble']);
    });

    it('falls back to browser OCR when only a model missing from the sandbox was saved', () => {
        localStorage.setItem('sandboxSelectedOcrModelKeys', JSON.stringify(['geminiPage']));
        const { result } = renderHook(() => useAnnotationOCR({ isSandbox: true }));
        expect(result.current.selectedOcrModelKeys).toEqual(['indraBubble']);
    });

    it('keeps Gemini page selection available outside the sandbox', () => {
        localStorage.setItem('selectedOcrModelKeys', JSON.stringify(['geminiPage']));
        const { result } = renderHook(() => useAnnotationOCR({ isSandbox: false }));
        expect(result.current.selectedOcrModelKeys).toEqual(['geminiPage']);
    });
});


describe('bubble OCR in the editor', () => {
    beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

    it('reads a bubble with bubble models only and keeps the LightOnOCR 3 transcript intact', async () => {
        localStorage.setItem('selectedOcrModelKeys', JSON.stringify(['lighton3BubbleWebgpu', 'lighton3Webgpu', 'deepseekPage']));
        const runOcr = browserModels({ lighton3BubbleWebgpu: '"BOUM !" ... oui ?', lighton3Webgpu: 'Page model text' });
        const options = editorProps({ allowPageModels: true });
        const { result } = renderHook(() => useAnnotationOCR(options));
        await act(async () => result.current.runLocalOcr({ x: 0, y: 0, w: 10, h: 10 }, 'b1'));
        expect(runOcr).toHaveBeenCalledOnce();
        expect(runOcr.mock.calls[0][0]).toBe('lighton3BubbleWebgpu');
        expect(generateDeepSeekOneShotBubbles).not.toHaveBeenCalled();
        const annotation = editedAnnotation(options);
        expect(annotation.texte_propose).toBe('"BOUM !" ... oui ?');
        expect(annotation.ocr_candidates.map(candidate => candidate.modelKey)).toEqual(['lighton3BubbleWebgpu']);
    });

    it('collects replies from both loaded browser models', async () => {
        localStorage.setItem('sandboxSelectedOcrModelKeys', JSON.stringify(['falconWebgpu', 'indraBubble']));
        const runOcr = browserModels({ falconWebgpu: 'Falcon text', indraBubble: 'Indra text' });
        const options = editorProps({ isSandbox: true });
        const { result } = renderHook(() => useAnnotationOCR(options));
        await act(async () => result.current.runLocalOcr({ x: 0, y: 0, w: 10, h: 10 }, 'b1'));
        expect(runOcr.mock.calls.map(call => call[0]).sort()).toEqual(['falconWebgpu', 'indraBubble']);
        expect(editedAnnotation(options).ocr_candidates.map(candidate => candidate.text).sort()).toEqual(['Falcon text', 'Indra text']);
    });

    it('offers page candidates after the bubble model candidates', async () => {
        localStorage.setItem('selectedOcrModelKeys', JSON.stringify(['indraBubble', 'lighton3Webgpu']));
        browserModels({ indraBubble: 'Bubble text' });
        const pageCandidates = [{ modelKey: 'lighton3Webgpu', label: 'LightOnOCR 3 BBox · Navigateur', text: 'Page text' }];
        const options = editorProps({ allowPageModels: true });
        const { result } = renderHook(() => useAnnotationOCR(options));
        await act(async () => result.current.runLocalOcr({ x: 0, y: 0, w: 10, h: 10 }, 'b1', { pageCandidates }));
        const annotation = editedAnnotation(options);
        expect(annotation.ocr_candidates.map(candidate => [candidate.modelKey, candidate.text])).toEqual([
            ['indraBubble', 'Bubble text'],
            ['lighton3Webgpu', 'Page text'],
        ]);
        expect(annotation.texte_propose).toBe('Bubble text');
        expect(options.openEditor).toHaveBeenCalledWith('b1');
    });

    it('opens the editor with the page candidates alone when no bubble model is selected', async () => {
        localStorage.setItem('selectedOcrModelKeys', JSON.stringify(['lighton3Webgpu']));
        const runOcr = browserModels({ lighton3Webgpu: 'unused' });
        const pageCandidates = [
            { modelKey: 'lighton3Webgpu', label: 'LightOnOCR 3 BBox · Navigateur', text: 'Première lecture' },
            { modelKey: 'deepseekPage', label: 'DeepSeek V4.1 Flash · Cloud', text: 'Seconde lecture' },
        ];
        const options = editorProps({ allowPageModels: true });
        const { result } = renderHook(() => useAnnotationOCR(options));
        await act(async () => result.current.runLocalOcr({ x: 0, y: 0, w: 10, h: 10 }, 'b1', { pageCandidates }));
        expect(runOcr).not.toHaveBeenCalled();
        expect(options.openEditor).toHaveBeenCalledWith('b1');
        const annotation = editedAnnotation(options);
        expect(annotation.ocr_candidates).toEqual(pageCandidates);
        expect(annotation.texte_propose).toBe('Première lecture');
    });
});

describe('bubble result reuse in the editor', () => {
    beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

    it('reuses background bubble results during review rather than reading twice', async () => {
        localStorage.setItem('sandboxSelectedOcrModelKeys', JSON.stringify(['indraBubble']));
        const runOcr = browserModels({ indraBubble: 'Fond texte' });
        const options = editorProps({ isSandbox: true });
        const { result } = renderHook(() => useAnnotationOCR(options));
        const box = { x: 10, y: 20, w: 100, h: 120 };
        await act(async () => result.current.runBackgroundOcr(box, 'detected-bubble-1'));
        await act(async () => result.current.runLocalOcr(box, 'detected-bubble-1'));
        expect(runOcr).toHaveBeenCalledOnce();
        expect(options.setPendingAnnotation).toHaveBeenCalled();
        // Asking again for the open bubble is a new reading.
        await act(async () => result.current.runLocalOcr());
        expect(runOcr).toHaveBeenCalledTimes(2);
    });
});

describe('reading outcomes in the editor', () => {
    beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

    it('opens an empty form when no model is loaded, without reporting an error', async () => {
        browserModels({});
        const options = editorProps();
        const { result } = renderHook(() => useAnnotationOCR(options));
        await act(async () => result.current.runLocalOcr({ x: 0, y: 0, w: 10, h: 10 }, 'b1'));
        expect(options.openEditor).toHaveBeenCalledWith('b1');
        expect(toast.error).not.toHaveBeenCalled();
        expect(toast.warning).not.toHaveBeenCalled();
    });

    it('never writes a late reading over another bubble opened meanwhile', async () => {
        browserModels({ indraBubble: 'Texte de b1' });
        const options = editorProps();
        const { result } = renderHook(() => useAnnotationOCR(options));
        await act(async () => result.current.runLocalOcr({ x: 0, y: 0, w: 10, h: 10 }, 'b1'));
        const other = { id: 'b2', texte_propose: 'Autre bulle' };
        expect(options.setPendingAnnotation.mock.lastCall[0](other)).toBe(other);
    });

    it('tells the user when Gemini could not read the bubble', async () => {
        browserModels({});
        localStorage.setItem('google_api_key', 'key');
        analyzeBubble.mockRejectedValue(new Error('Service indisponible'));
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { result } = renderHook(() => useAnnotationOCR(editorProps()));
        await act(async () => result.current.handleRetryWithCloud());
        expect(toast.error).toHaveBeenCalledWith('Gemini n’a pas pu lire cette bulle.', { description: 'Service indisponible' });
    });
});
