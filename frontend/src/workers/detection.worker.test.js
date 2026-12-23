import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ download: vi.fn(), createSession: vi.fn() }));
vi.mock('onnxruntime-web', () => ({ env: { wasm: {} }, InferenceSession: { create: mocks.createSession }, Tensor: class {} }));
vi.mock('../lib/modelDownload', () => ({ downloadModel: mocks.download }));

let send;
let answers;

describe('detection worker', () => {
    beforeEach(async () => {
        vi.resetModules();
        mocks.download.mockReset().mockResolvedValue(new Uint8Array(1));
        mocks.createSession.mockReset().mockResolvedValue({});
        answers = [];
        vi.stubGlobal('self', {
            location: { origin: 'http://localhost' },
            addEventListener: (_type, listener) => { send = data => listener({ data }); },
            postMessage: data => answers.push(data),
        });
        await import('./detection.worker.js');
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('is ready only once the three models are loaded', async () => {
        let finishLast;
        mocks.download.mockResolvedValueOnce(new Uint8Array(1)).mockResolvedValueOnce(new Uint8Array(1))
            .mockReturnValueOnce(new Promise(resolve => { finishLast = resolve; }));
        const loading = send({ type: 'init' });
        await vi.waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(3));
        expect(answers.map(({ status }) => status)).not.toContain('ready');
        finishLast(new Uint8Array(1));
        await loading;
        expect(answers.at(-1)).toEqual({ status: 'ready' });
    });

    it('reports a failed panel model instead of pretending to be ready', async () => {
        mocks.download.mockResolvedValueOnce(new Uint8Array(1)).mockRejectedValueOnce(new Error('Réseau coupé'));
        await send({ type: 'init' });
        expect(answers).toEqual([{ status: 'error', error: 'Réseau coupé' }]);
        await send({ type: 'run', requestId: 'r1', imageBlob: new Blob(['page']) });
        expect(answers.at(-1)).toMatchObject({ status: 'error', requestId: 'r1' });
    });

    it('answers a detection asked before the models are loaded', async () => {
        await send({ type: 'run', requestId: 'r1', imageBlob: new Blob(['page']) });
        expect(answers).toEqual([{ status: 'error', requestId: 'r1', error: expect.stringContaining('pas chargé') }]);
    });
});
