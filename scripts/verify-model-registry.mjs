// Re-reads every pinned Hugging Face artifact and compares it with the model registry.
// Needs network access, read-only and anonymous: node scripts/verify-model-registry.mjs
import fs from 'node:fs';
import process from 'node:process';

const readJson = relativePath => JSON.parse(fs.readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8'));
const registry = readJson('packages/shared/src/model-registry.json');
const documents = new Map();
const failures = [];
let checks = 0;

function fetchJson(url) {
    if (!documents.has(url)) {
        documents.set(url, fetch(url, { signal: AbortSignal.timeout(60_000) }).then(response => {
            if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
            return response.json();
        }));
    }
    return documents.get(url);
}

function resolvePointer(document, pointer) {
    return pointer.slice(1).split('/')
        .map(token => token.replaceAll('~1', '/').replaceAll('~0', '~'))
        .reduce((value, token) => value?.[token], document);
}

function expectEqual(label, actual, expected) {
    checks += 1;
    if (actual !== expected) failures.push(`${label}: registry ${expected}, pinned artifact ${actual}`);
}

const sumNumbers = value => Array.isArray(value) ? value.reduce((total, item) => total + sumNumbers(item), 0) : value;

async function verifyBenchmark(id, { benchmark }) {
    const artifact = await fetchJson(benchmark.source_url.replace('/blob/', '/resolve/'));
    for (const [metricId, metric] of Object.entries(benchmark.metrics)) {
        expectEqual(`${id}.${metricId}`, resolvePointer(artifact, metric.source_path), metric.value);
    }
    const { url, path, aggregate } = benchmark.sample_count_source;
    const countArtifact = url ? await fetchJson(url.replace('/blob/', '/resolve/')) : artifact;
    const count = resolvePointer(countArtifact, path);
    expectEqual(`${id}.sample_count`, aggregate === 'sum' ? sumNumbers(count) : count, benchmark.sample_count);
}

async function verifyBrowserFiles(id, { artifact, browser }) {
    const revision = browser.revision || artifact.revision;
    const tree = await fetchJson(`https://huggingface.co/api/models/${artifact.repository}/tree/${revision}?recursive=true`);
    for (const [file, identity] of Object.entries(browser.files)) {
        const entry = tree.find(({ path }) => path === file);
        expectEqual(`${id}/${file} bytes`, entry?.size, identity.bytes);
        expectEqual(`${id}/${file} sha256`, entry?.lfs?.oid, identity.sha256);
    }
}

await Promise.all(Object.entries(registry.models).flatMap(([id, model]) => [
    model.benchmark.status === 'published' && verifyBenchmark(id, model),
    model.browser?.files && verifyBrowserFiles(id, model),
].filter(Boolean).map(check => check.catch(error => failures.push(`${id}: ${error.message}`)))));

if (failures.length) {
    console.error(`Model registry differs from the pinned artifacts:\n- ${failures.join('\n- ')}`);
    process.exitCode = 1;
} else {
    console.log(`${checks} values match the pinned artifacts.`);
}
