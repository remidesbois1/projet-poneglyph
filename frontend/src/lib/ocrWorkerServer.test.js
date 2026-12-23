import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serveOcrEngine } from './ocrWorkerServer';

let send;
let answers;
const statuses = () => answers.map(({ status }) => status);

describe('WebGPU OCR worker protocol', () => {
    beforeEach(() => {
        answers = [];
        vi.stubGlobal('self', {
            addEventListener: (_type, listener) => { send = data => listener({ data }); },
            postMessage: data => answers.push(data),
        });
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('interrupts the running reading and skips a cancelled queued one', async () => {
        const recognize = vi.fn((_image, _onToken, { signal }) => new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
        }));
        serveOcrEngine({ load: vi.fn(), recognize }, 'falconWebgpu');
        send({ type: 'run', requestId: 'running', imageBlob: 'a' });
        send({ type: 'run', requestId: 'queued', imageBlob: 'b' });
        await vi.waitFor(() => expect(recognize).toHaveBeenCalledOnce());
        send({ type: 'cancel', requestId: 'queued' });
        send({ type: 'cancel', requestId: 'running' });
        await vi.waitFor(() => expect(answers).toHaveLength(2));
        expect(answers).toEqual([
            expect.objectContaining({ status: 'error', requestId: 'running', cancelled: true }),
            expect.objectContaining({ status: 'error', requestId: 'queued', cancelled: true }),
        ]);
        expect(recognize).toHaveBeenCalledOnce();
    });

    it('announces a lost GPU, but not one released on purpose', async () => {
        for (const [reason, expected] of [['unknown', ['ready', 'error']], ['destroyed', ['ready']]]) {
            answers = [];
            let lose;
            serveOcrEngine({ load: vi.fn(), device: { lost: new Promise(resolve => { lose = resolve; }) } }, 'suryaWebgpu');
            send({ type: 'init' });
            await vi.waitFor(() => expect(statuses()).toEqual(['ready']));
            lose({ reason });
            await new Promise(resolve => setTimeout(resolve));
            expect(statuses()).toEqual(expected);
            if (reason === 'unknown') expect(answers.at(-1)).toMatchObject({ fatal: true });
        }
    });
});
