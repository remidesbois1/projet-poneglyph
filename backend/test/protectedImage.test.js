const assert = require('node:assert/strict');
const test = require('node:test');
const sharp = require('sharp');
const { createPublicPreviewImage } = require('../src/utils/protectedImage');
const { createImageThumbnail } = require('../src/utils/imageThumbnail');

// A page-like scan: two "bubbles" of text whose glyphs scale with the scan, on white paper.
async function createScan(width) {
  const height = Math.round(width * 1.5);
  const unit = width / 1000;
  const lines = (y) => Array.from({ length: 6 }, (_, line) => (
    `<text x="${100 * unit}" y="${y * unit + line * 30 * unit}" font-size="${26 * unit}" font-family="sans-serif" font-weight="bold">JE SERAI LE ROI DES PIRATES</text>`
  )).join('');
  const strokes = (y) => Array.from({ length: 60 }, (_, index) => (
    `<rect x="${(100 + index * 10) * unit}" y="${y * unit}" width="${4 * unit}" height="${150 * unit}"/>`
  )).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="white"/>${lines(140)}${strokes(300)}${lines(940)}${strokes(1100)}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

const HIDDEN_TEXT = { x: 100, y: 110, w: 600, h: 340 };
const REVEALED_TEXT = { x: 100, y: 910, w: 600, h: 340 };

const scale = (box, unit) => Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Math.round(value * unit)]));

// Mean absolute difference between neighbouring pixels at a fixed reading size: what makes letters legible.
async function sharpness(image, box) {
  const width = 1000;
  const { data, info } = await sharp(image).greyscale().resize({ width }).raw().toBuffer({ resolveWithObject: true });
  let total = 0;
  let count = 0;
  for (let y = box.y; y < box.y + box.h; y += 1) {
    for (let x = box.x + 1; x < box.x + box.w; x += 1) {
      const at = (y * info.width + x) * info.channels;
      total += Math.abs(data[at] - data[at - info.channels]);
      count += 1;
    }
  }
  return total / count;
}

test('text outside validated bubbles is unreadable in the public preview, whatever the scan size', async () => {
  for (const width of [600, 1000, 4000]) {
    const scan = await createScan(width);
    const preview = await createPublicPreviewImage(scan, []);
    const metadata = await sharp(preview).metadata();
    assert.equal(metadata.width, width, 'bubble coordinates are pixels of the original');
    assert.equal(metadata.height, width * 1.5);

    const before = await sharpness(scan, HIDDEN_TEXT);
    assert.ok(before > 20, `the synthetic text must be sharp to start with (${before})`);
    for (const image of [preview, await createImageThumbnail(preview, { width: 640 })]) {
      const after = await sharpness(image, HIDDEN_TEXT);
      assert.ok(after < before * 0.05, `${width}px scan: ${after.toFixed(2)} left out of ${before.toFixed(2)}`);
    }
  }
});

test('only the validated bubble stays sharp', async () => {
  const width = 2000;
  const scan = await createScan(width);
  const preview = await createPublicPreviewImage(scan, [scale(REVEALED_TEXT, width / 1000)]);
  assert.ok(await sharpness(preview, REVEALED_TEXT) > await sharpness(scan, REVEALED_TEXT) * 0.7);
  assert.ok(await sharpness(preview, HIDDEN_TEXT) < await sharpness(scan, HIDDEN_TEXT) * 0.05);
});

test('bubbles crossing or outside the image and rotated scans are handled', async () => {
  const scan = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#ffffff' } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const metadata = await sharp(await createPublicPreviewImage(scan, [
    { x: 150, y: 250, w: 500, h: 500 },
    { x: 5000, y: 5000, w: 10, h: 10 },
    { x: 0, y: 0, w: 0, h: 10 },
  ])).metadata();
  assert.deepEqual([metadata.width, metadata.height], [200, 300]);
});
