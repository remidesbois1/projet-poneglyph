import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import modelRegistry from '@poneglyph/shared/model-registry.json' with { type: 'json' };

const HUB = 'https://huggingface.co';

/** Same pinned revisions as the annotation editor. */
function pinnedModels() {
  const { models } = modelRegistry;
  const readerNet = models['readernet-reading-order'];
  const falcon = models['falcon-bubble'];
  return {
    readerNet: { repository: readerNet.artifact.repository, revision: readerNet.artifact.revision, files: readerNet.browser.files },
    indra: { repository: models['indra-bubble'].artifact.repository, revision: models['indra-bubble'].artifact.revision },
    falcon: {
      repository: falcon.artifact.repository,
      revision: falcon.batch.executions.find(({ executionKey }) => executionKey === 'falconWebgpu').artifactRevision,
    },
  };
}

async function download(url, file, { bytes, sha256 }) {
  await mkdir(path.dirname(file), { recursive: true });
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Model file not available: ${url} (HTTP ${response.status}).`);
  const partial = `${file}.${process.pid}.part`;
  const output = fs.createWriteStream(partial);
  const hash = createHash('sha256');
  let received = 0;
  try {
    for await (const chunk of response.body) {
      hash.update(chunk);
      received += chunk.length;
      if (!output.write(chunk)) await new Promise((resolve) => { output.once('drain', resolve); });
    }
    await new Promise((resolve, reject) => { output.end((error) => (error ? reject(error) : resolve())); });
    if (bytes && received !== bytes) throw new Error(`Incomplete download: ${url}.`);
    if (sha256 && hash.digest('hex') !== sha256) throw new Error(`Wrong checksum: ${url}.`);
    await rename(partial, file);
  } finally {
    output.destroy();
    await rm(partial, { force: true });
  }
}

/**
 * Local copies of the OCR models, downloaded once (about 650 MB) and checked by SHA-256.
 * Resolves with the paths and manifests expected by the worker.
 */
export async function prepareModels(modelsDir, onProgress = () => {}) {
  const pins = pinnedModels();
  const directoryOf = ({ repository, revision }) => path.join(modelsDir, repository.replace('/', '--'), revision);

  async function local(pin, name, expected = {}) {
    const file = path.join(directoryOf(pin), name);
    const size = await stat(file).then((info) => info.size, () => null);
    if (size === null || (expected.bytes && size !== expected.bytes)) {
      onProgress(`Downloading ${path.basename(name)}${expected.bytes ? ` (${Math.max(1, Math.round(expected.bytes / 1e6))} MB)` : ''}`);
      await download(`${HUB}/${pin.repository}/resolve/${pin.revision}/${name}`, file, expected);
    }
    return file;
  }
  const readJson = async (pin, name) => JSON.parse(await readFile(await local(pin, name), 'utf8'));

  const readerNet = {};
  for (const [name, expected] of Object.entries(pins.readerNet.files)) readerNet[path.basename(name, '.onnx')] = await local(pins.readerNet, name, expected);

  const indraManifest = await readJson(pins.indra, 'onnx/browser_manifest.json');
  const indra = {
    manifest: indraManifest,
    det: await local(pins.indra, indraManifest.files.det.path, indraManifest.files.det),
    rec: await local(pins.indra, indraManifest.files.rec.path, indraManifest.files.rec),
  };

  const falconManifest = await readJson(pins.falcon, 'onnx/browser_manifest.json');
  await local(pins.falcon, 'onnx/decoder.onnx.data', falconManifest.files['decoder.onnx.data']);
  const falcon = {
    manifest: falconManifest,
    tokenizer: await readJson(pins.falcon, 'onnx/tokenizer.json'),
    tokenizerConfig: await readJson(pins.falcon, 'onnx/tokenizer_config.json'),
    decoder: await local(pins.falcon, 'onnx/decoder.onnx', falconManifest.files['decoder.onnx']),
  };

  // Only the pinned revisions are ever read again.
  for (const pin of Object.values(pins)) {
    const directory = path.dirname(directoryOf(pin));
    for (const revision of await readdir(directory)) {
      if (revision !== pin.revision) await rm(path.join(directory, revision), { recursive: true, force: true });
    }
  }
  return { readerNet, indra, falcon };
}

