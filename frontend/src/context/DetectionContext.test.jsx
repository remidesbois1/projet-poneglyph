import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkerMock } from './workerMock.testUtils';
import { DetectionProvider, useDetection } from './DetectionContext';

let hook;
const renderProvider = () => { hook = renderHook(() => useDetection(), { wrapper: DetectionProvider }).result; };
const load = async () => {
    let ready;
    await act(async () => { ready = hook.current.loadDetectionModel(); });
    return { ready, worker: WorkerMock.instances.at(-1) };
};

describe('bubble detector', () => {
    beforeEach(() => { WorkerMock.reset(); vi.stubGlobal('Worker', WorkerMock); });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('starts no worker before it is asked to, and stops it with the provider', async () => {
        renderProvider();
        expect(WorkerMock.instances).toHaveLength(0);
        const { worker } = await load();
        await load();
        expect(WorkerMock.instances).toHaveLength(1);
        cleanup();
        expect(worker.isTerminated).toBe(true);
    });

    it('reports a failed load as an error, then loads again with a fresh worker', async () => {
        renderProvider();
        const { ready, worker } = await load();
        await act(async () => worker.emit({ status: 'error', error: 'Serveur de modèles injoignable.' }));
        await expect(ready).rejects.toThrow('injoignable');
        expect(hook.current).toMatchObject({ detectionStatus: 'error', detectionError: 'Serveur de modèles injoignable.' });
        await expect(hook.current.detectBubbles(new Blob(['page']))).rejects.toThrow('pas chargé');
        expect(worker.isTerminated).toBe(true);

        const retry = await load();
        expect(retry.worker).not.toBe(worker);
        await act(async () => retry.worker.emit({ status: 'ready' }));
        await expect(retry.ready).resolves.toBeUndefined();
        expect(hook.current).toMatchObject({ detectionStatus: 'ready', detectionError: null });
    });

    it('settles everything when the worker itself crashes', async () => {
        renderProvider();
        const { worker } = await load();
        await act(async () => worker.emit({ status: 'ready' }));
        const pending = hook.current.detectBubbles(new Blob(['page']));
        pending.catch(() => {});
        await act(async () => worker.fail('Script introuvable'));
        await expect(pending).rejects.toThrow('Script introuvable');
        expect(hook.current.detectionStatus).toBe('error');
    });

    it('keeps the detector ready when a single detection fails', async () => {
        renderProvider();
        const { worker } = await load();
        await act(async () => worker.emit({ status: 'ready' }));
        const pending = hook.current.detectBubbles(new Blob(['page']));
        worker.emit({ status: 'error', requestId: worker.runs()[0].requestId, error: 'Image illisible' });
        await expect(pending).rejects.toThrow('Image illisible');
        expect(hook.current.detectionStatus).toBe('ready');
    });

    it('routes responses by request and ignores a cancelled one', async () => {
        renderProvider();
        const { worker } = await load();
        await act(async () => worker.emit({ status: 'ready' }));

        const controller = new AbortController();
        const first = hook.current.detectBubbles(new Blob(['A']), { signal: controller.signal });
        const second = hook.current.detectBubbles(new Blob(['B']));
        const [runA, runB] = worker.runs();
        controller.abort();
        await expect(first).rejects.toMatchObject({ name: 'AbortError' });
        expect(worker.sent).toContainEqual({ type: 'cancel', requestId: runA.requestId });

        worker.emit({ status: 'complete', requestId: runA.requestId, boxes: ['A'] });
        worker.emit({ status: 'complete', requestId: runB.requestId, boxes: ['B'] });
        await expect(second).resolves.toEqual(['B']);
    });
});
