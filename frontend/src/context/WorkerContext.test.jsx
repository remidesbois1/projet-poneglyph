import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimOcrResources } from '@/lib/ocrResourceOwnership';
import { WorkerMock } from './workerMock.testUtils';
import { WorkerProvider, useWorker } from './WorkerContext';

let hook;
const renderProvider = () => { hook = renderHook(() => useWorker(), { wrapper: WorkerProvider }).result; };
async function load(key, { ready = true } = {}) {
    await act(async () => { hook.current.loadModel(key); });
    const worker = WorkerMock.instances.at(-1);
    if (ready) await act(async () => worker.emit({ status: 'ready' }));
    return worker;
}

describe('browser OCR models', () => {
    beforeEach(() => { WorkerMock.reset(); vi.stubGlobal('Worker', WorkerMock); });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('keeps several models ready, each with its own worker and its own requests', async () => {
        renderProvider();
        const bubble = await load('lighton3BubbleWebgpu');
        const page = await load('lighton3Webgpu');
        expect(bubble.url).toContain('lighton3Bubble.worker.js');
        expect(page.url).toContain('lighton3.worker.js');
        await act(async () => { hook.current.loadModel('lighton3BubbleWebgpu'); });
        expect(WorkerMock.instances).toHaveLength(2);

        const bubbleText = hook.current.runOcr('lighton3BubbleWebgpu', new Blob(['crop']));
        const pageText = hook.current.runOcr('lighton3Webgpu', new Blob(['page']));
        page.emit({ status: 'complete', requestId: page.runs()[0].requestId, text: 'page' });
        bubble.emit({ status: 'complete', requestId: bubble.runs()[0].requestId, text: 'bulle' });
        await expect(bubbleText).resolves.toMatchObject({ text: 'bulle' });
        await expect(pageText).resolves.toMatchObject({ text: 'page' });

        cleanup();
        expect(WorkerMock.instances.every(worker => worker.isTerminated)).toBe(true);
    });

    it('frees an unloaded model and rejects its readings', async () => {
        renderProvider();
        const worker = await load('suryaWebgpu');
        const reading = hook.current.runOcr('suryaWebgpu', new Blob(['crop']));
        reading.catch(() => {});
        await act(async () => hook.current.unloadModel('suryaWebgpu'));
        expect(worker.isTerminated).toBe(true);
        await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
        expect(hook.current.modelStates.suryaWebgpu).toBeUndefined();
    });

    it('discards the worker of a lost GPU and starts a new one on the next load', async () => {
        renderProvider();
        const lost = await load('falconWebgpu');
        await act(async () => lost.emit({ status: 'error', fatal: true, error: 'La carte graphique a cessé de répondre.' }));
        expect(lost.isTerminated).toBe(true);
        expect(hook.current.modelStates.falconWebgpu).toMatchObject({ status: 'error', error: 'La carte graphique a cessé de répondre.' });

        const fresh = await load('falconWebgpu');
        expect(fresh).not.toBe(lost);
        expect(hook.current.modelStates.falconWebgpu.status).toBe('ready');
    });

    it('recreates a worker whose script never started', async () => {
        renderProvider();
        const broken = await load('indraBubble', { ready: false });
        await act(async () => broken.fail('Script introuvable'));
        expect(hook.current.modelStates.indraBubble).toMatchObject({ status: 'error', error: 'Script introuvable' });
        await load('indraBubble');
        expect(WorkerMock.instances).toHaveLength(2);
        expect(hook.current.modelStates.indraBubble.status).toBe('ready');
    });

    it('refuses to load, with the reason, while a chapter batch owns the resources', async () => {
        renderProvider();
        const release = claimOcrResources('batch');
        try {
            await act(async () => { hook.current.loadModel('indraBubble'); });
            expect(WorkerMock.instances).toHaveLength(0);
            expect(hook.current.modelStates.indraBubble).toMatchObject({ status: 'error', error: expect.stringContaining('lot OCR') });
        } finally { release(); }
    });
});
