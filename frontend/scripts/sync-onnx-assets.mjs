import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontendRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const targetDirectory = join(frontendRoot, 'public', 'onnx');
const RUNTIME_ASSET = /^ort-wasm-simd-threaded(?:\.(?:asyncify|jsep|jspi))?\.(?:mjs|wasm)$/;

async function copyAssets(sourceDirectory, destination, required, pattern) {
  const assets = (await readdir(sourceDirectory)).filter((name) => pattern.test(name));
  for (const asset of required) {
    if (!assets.includes(asset)) {
      throw new Error(`onnxruntime-web is missing required runtime asset: ${asset}`);
    }
  }
  await mkdir(destination, { recursive: true });
  await Promise.all(assets.map((asset) => (
    copyFile(join(sourceDirectory, asset), join(destination, asset))
  )));
  return assets.length;
}

await rm(targetDirectory, { recursive: true, force: true });

const count = await copyAssets(dirname(fileURLToPath(import.meta.resolve('onnxruntime-web'))), targetDirectory, [
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
], RUNTIME_ASSET);

// Transformers.js ships its own ONNX Runtime version, whose files are not interchangeable with the ones above.
const requireFromTransformers = createRequire(import.meta.resolve('@huggingface/transformers'));
const transformersCount = await copyAssets(
  dirname(requireFromTransformers.resolve('onnxruntime-web')),
  join(targetDirectory, 'transformers'),
  ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'],
  /^ort-wasm-simd-threaded\.asyncify\.(?:mjs|wasm)$/,
);

console.log(`Synchronized ${count + transformersCount} ONNX Runtime Web assets.`);
