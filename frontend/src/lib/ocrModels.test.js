import { describe, expect, it } from 'vitest';
import registry from '@poneglyph/shared/model-registry.json';
import { browserModelBase, browserModelFile, isPinnedModelUrl } from './browserModels';
import { DEFAULT_OCR_MODEL_KEYS, OCR_MODELS, isSelectableOcrModel } from './ocrModels';

describe('OCR model life cycle', () => {
    it('gives every model a known stage and preselects only the default one', () => {
        for (const model of Object.values(OCR_MODELS)) {
            expect(['default', 'alternative', 'experimental', 'retired']).toContain(model.lifecycle);
        }
        expect(DEFAULT_OCR_MODEL_KEYS).toEqual(['indraBubble']);
    });

    it('never offers a retired model for new annotations', () => {
        expect(OCR_MODELS.ppocrv6Line.lifecycle).toBe('retired');
        expect(isSelectableOcrModel(OCR_MODELS.ppocrv6Line)).toBe(false);
        expect(isSelectableOcrModel(OCR_MODELS.falconWebgpu)).toBe(true);
    });
});

describe('pinned browser artifacts', () => {
    it('builds every WebGPU address from the registry', () => {
        for (const key of ['falconWebgpu', 'suryaWebgpu', 'lighton3Webgpu', 'lighton3BubbleWebgpu']) {
            expect(browserModelBase(key)).toMatch(/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}$/);
        }
        // The browser runs an ONNX export published after the benchmarked native weights.
        const page = registry.models['lighton3-bbox'];
        expect(browserModelBase('lighton3Webgpu')).toContain(page.batch.executions[0].artifactRevision);
    });

    it('describes each downloaded file with its size and checksum', () => {
        for (const [id, { browser }] of Object.entries(registry.models)) {
            for (const path of Object.keys(browser?.files ?? {})) {
                const file = browserModelFile(id, path);
                expect(isPinnedModelUrl(file.url)).toBe(true);
                expect(file.bytes).toBeGreaterThan(0);
                expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
            }
        }
    });
});
