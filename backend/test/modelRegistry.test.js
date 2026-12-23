const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const rootDir = path.resolve(__dirname, '..', '..');
const registry = require('@poneglyph/shared/model-registry.json');

test('published model metrics carry complete pinned provenance', () => {
    for (const [id, model] of Object.entries(registry.models)) {
        assert.ok(model.display_name, `${id}: display_name`);
        assert.ok(model.artifact?.revision, `${id}: artifact revision`);
        if (model.benchmark.status !== 'published') continue;

        for (const field of ['dataset', 'split', 'date', 'hardware', 'protocol', 'source_url', 'primary_metric']) {
            assert.ok(model.benchmark[field], `${id}: benchmark.${field}`);
        }
        assert.ok(Number.isInteger(model.benchmark.sample_count) && model.benchmark.sample_count > 0);
        assert.ok(model.benchmark.source_url.includes(model.artifact.revision), `${id}: unpinned source URL`);
        assert.ok(model.benchmark.metrics[model.benchmark.primary_metric], `${id}: missing primary metric`);
        for (const metric of Object.values(model.benchmark.metrics)) {
            assert.ok(Number.isFinite(metric.value));
            assert.ok(metric.value >= 0);
            if (metric.unit === 'ratio') assert.ok(metric.value <= 1);
        }
    }
});

function runGenerator(...args) {
    return spawnSync(process.execPath, ['scripts/render-model-registry.mjs', ...args], { cwd: rootDir, encoding: 'utf8' });
}

test('generated README, notices, model-card fragments and release notes match the registry', () => {
    const result = runGenerator('--check');
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test('the registry check rejects a fragment without a model and a metric without its source', (t) => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'model-registry-'));
    t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
    const registryFile = 'packages/shared/src/model-registry.json';
    for (const entry of ['README.md', 'THIRD_PARTY_NOTICES.md', 'documentation/generated', registryFile]) {
        fs.cpSync(path.join(rootDir, entry), path.join(copy, entry), { recursive: true });
    }

    const orphan = path.join(copy, 'documentation/generated/hugging-face/withdrawn-model.md');
    fs.writeFileSync(orphan, '# Withdrawn\n');
    const withOrphan = runGenerator('--check', '--root', copy);
    assert.equal(withOrphan.status, 1);
    assert.match(withOrphan.stderr, /withdrawn-model\.md/);
    assert.equal(runGenerator('--root', copy).status, 0);
    assert.equal(fs.existsSync(orphan), false);

    const incomplete = structuredClone(registry);
    delete incomplete.models['lighton-bubble'].benchmark.metrics.cer.source_path;
    fs.writeFileSync(path.join(copy, registryFile), JSON.stringify(incomplete));
    const withoutSource = runGenerator('--check', '--root', copy);
    assert.notEqual(withoutSource.status, 0);
    assert.match(withoutSource.stderr, /lighton-bubble\.cer: missing source_path/);
});

test('the desktop manifest pins the revisions of the shared registry', () => {
    const desktop = JSON.parse(fs.readFileSync(path.join(rootDir, 'desktop_backend', 'model_registry.json'), 'utf8'));
    const known = Object.values(registry.models).map(({ artifact }) => `${artifact.repository}@${artifact.revision}`);
    for (const [id, model] of Object.entries(desktop.models)) {
        assert.ok(known.includes(`${model.repo_id}@${model.revision}`), `${id}: ${model.repo_id}@${model.revision}`);
    }
});

test('frontend marketing surfaces do not contain legacy CER claims', () => {
    const files = [
        'frontend/src/context/WorkerContext.jsx',
        'frontend/src/components/LandingPageClient.jsx',
        'frontend/src/lib/ocrModels.js',
        'frontend/src/components/ModelBenchmarkRegistry.jsx',
    ];
    const source = files.map(file => fs.readFileSync(path.join(rootDir, file), 'utf8')).join('\n');
    assert.doesNotMatch(source, /<\s*0[.,]1\s*%/i);
    assert.doesNotMatch(source, /CER\s+1[.,]92\s*%/i);
    assert.doesNotMatch(source, /CER\s+~\s*0[.,]5\s*%/i);
    assert.match(source, /formatRegistryMetric/);
});
