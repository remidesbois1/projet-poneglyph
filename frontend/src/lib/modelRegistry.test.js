import { describe, expect, it } from 'vitest';
import registry from '@poneglyph/shared/model-registry.json';
import {
    PUBLISHED_MODEL_BENCHMARKS,
    formatRegistryMetric,
} from './modelRegistry';

describe('model registry', () => {
    it('publishes only traceable finite metrics', () => {
        expect(PUBLISHED_MODEL_BENCHMARKS.length).toBeGreaterThan(0);
        for (const model of PUBLISHED_MODEL_BENCHMARKS) {
            const benchmark = model.benchmark;
            expect(benchmark.dataset).toBeTruthy();
            expect(benchmark.split).toBeTruthy();
            expect(benchmark.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            expect(benchmark.hardware).toBeTruthy();
            expect(benchmark.protocol).toBeTruthy();
            expect(benchmark.sample_count).toBeGreaterThan(0);
            expect(benchmark.source_url).toContain(model.artifact.revision);
            expect(benchmark.metrics[benchmark.primary_metric]).toBeTruthy();
            Object.values(benchmark.metrics).forEach(metric => expect(Number.isFinite(metric.value)).toBe(true));
        }
    });

    it('formats the exact published values used by the UI', () => {
        expect(formatRegistryMetric('lighton-bubble')).toBe('CER 0,424 %');
        expect(formatRegistryMetric('lighton3-bubble')).toBe('CER WebGPU 0,394 %');
        expect(formatRegistryMetric('surya-bubble')).toBe('CER 0,465 %');
        expect(formatRegistryMetric('ppocrv6-line')).toBe('CER 0,904 %');
        expect(formatRegistryMetric('readernet-reading-order')).toBe('Exact panel 95,65 %');
        expect(formatRegistryMetric('gemini-flash-lite')).toBe('Benchmark comparable non publié');
    });

    it('pins both Surya bubble runtimes to the same checkpoint and voter identity', () => {
        const native = registry.models['surya-bubble'];
        const browser = registry.models['surya-bubble-webgpu'];
        expect(browser.artifact.revision).toBe(native.artifact.revision);
        expect(browser.batch.sourceCheckpoint).toBe(native.batch.sourceCheckpoint);
        expect(browser.batch.recognizerId).toBe(native.batch.recognizerId);
    });

    it('runs batch models at the published revision', () => {
        for (const [id, model] of Object.entries(registry.models)) {
            // The LightOnOCR 3 page benchmark is native; its WebGPU export is a separate revision.
            if (!model.batch || id === 'lighton3-bbox') continue;
            for (const execution of model.batch.executions) expect(execution.artifactRevision).toBe(model.artifact.revision);
        }
    });
});
