import { describe, expect, it, vi } from 'vitest';
import { encodeCanvas } from './tomeArchive';

const canvasSupporting = (...types) => ({
    toBlob: vi.fn((resolve, type) => resolve(new Blob(['x'], { type: types.includes(type) ? type : 'image/png' }))),
});
const qualities = { avif: 0.82, webp: 0.85 };

describe('encodeCanvas', () => {
    it('uses AVIF when the browser really produces it', async () => {
        expect((await encodeCanvas(canvasSupporting('image/avif'), qualities, new Set())).type).toBe('image/avif');
    });

    it('falls back when the browser silently answers with a PNG, and stops asking', async () => {
        const unsupported = new Set();
        const canvas = canvasSupporting('image/webp', 'image/jpeg');
        expect((await encodeCanvas(canvas, qualities, unsupported)).type).toBe('image/webp');
        await encodeCanvas(canvas, qualities, unsupported);
        expect(canvas.toBlob.mock.calls.map(([, type]) => type)).toEqual(['image/avif', 'image/webp', 'image/webp']);
    });

    it('uses JPEG without a WebP encoder and never returns a PNG', async () => {
        expect((await encodeCanvas(canvasSupporting('image/jpeg'), qualities, new Set())).type).toBe('image/jpeg');
        await expect(encodeCanvas(canvasSupporting(), qualities, new Set())).rejects.toThrow('ne peut pas convertir');
    });
});
