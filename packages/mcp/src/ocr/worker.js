/**
 * OCR thread. ONNX Runtime blocks its thread while it computes: the MCP server must keep answering.
 * Detection, reading order, Indra and Falcon preprocessing are the modules of the annotation editor.
 */
import os from 'node:os';
import { parentPort, workerData } from 'node:worker_threads';
import { createCanvas } from '@napi-rs/canvas';
import ort from 'onnxruntime-node';
import { rgbaToGray, runIndraBubble } from '../../../../frontend/src/lib/indraOcr.js';
import { applyOcrTextRules, capitalizeOcrSentenceStarts } from '../../../../frontend/src/lib/ocr-utils.js';
import { detectBubbles, readPage } from '../../../../frontend/src/lib/readerNet.js';
import { clipBox, coverage, iou } from '../geometry.js';
import { decodeImage, toGray } from '../images.js';
import { loadFalcon } from './falcon.js';
import { findDarkBubbles } from './ink.js';

// ONNX Runtime stores float16 in this class when it exists, but its native binding cannot read it (Node 24).
delete globalThis.Float16Array;
globalThis.OffscreenCanvas = class { constructor(width, height) { return createCanvas(width, height); } };

const WEAK_SCORE = 0.05;
// The detector shrinks a page by half: small bubbles come back when it looks at one part at a time.
const TILE = { size: 600, overlap: 100, score: 0.15 };
// Each session keeps its own spinning threads: with the default (all cores) they slow each other down fivefold.
const sessionOptions = (threads) => ({
  executionProviders: ['cpu'],
  graphOptimizationLevel: 'all',
  logSeverityLevel: 3,
  intraOpNumThreads: Math.min(threads, os.availableParallelism()),
});

async function loadModels({ readerNet, indra, falcon }) {
  const open = (file) => ort.InferenceSession.create(file, sessionOptions(4));
  return {
    reader: {
      ort,
      bubbleSession: await open(readerNet.bubble_detector),
      panelSession: await open(readerNet.panel_detector),
      orderingSession: await open(readerNet.ordering),
    },
    indra: { detSession: await open(indra.det), recSession: await open(indra.rec), manifest: indra.manifest },
    falcon: await loadFalcon(ort, falcon, sessionOptions(8)),
  };
}

function crop(page, { x, y, w, h }) {
  const canvas = createCanvas(w, h);
  canvas.getContext('2d').drawImage(page, x, y, w, h, 0, 0, w, h);
  return canvas;
}

async function readArea(models, page, box) {
  const area = crop(page, box);
  const { data } = area.getContext('2d').getImageData(0, 0, box.w, box.h);
  const { raw } = await runIndraBubble(ort, models.indra, rgbaToGray(data, box.w, box.h), box.w, box.h);
  return {
    indra: applyOcrTextRules(raw, models.indra.manifest.postprocess),
    falcon: capitalizeOcrSentenceStarts(await models.falcon(area)),
  };
}

function tileStarts(length) {
  const count = Math.max(1, Math.ceil((length - TILE.overlap) / (TILE.size - TILE.overlap)));
  return Array.from({ length: count }, (_, index) => (count === 1 ? 0 : Math.round(index * (length - TILE.size) / (count - 1))));
}

async function detectOnTiles(reader, page) {
  const found = [];
  for (const left of tileStarts(page.width)) {
    for (const top of tileStarts(page.height)) {
      const [w, h] = [Math.min(TILE.size, page.width), Math.min(TILE.size, page.height)];
      for (const box of await detectBubbles(reader, crop(page, { x: left, y: top, w, h }), TILE.score)) {
        // A bubble cut by the side of a tile is whole in the next one.
        const isCut = (box.x < 4 && left > 0) || (box.y < 4 && top > 0)
          || (box.x + box.w > w - 4 && left + w < page.width) || (box.y + box.h > h - 4 && top + h < page.height);
        if (!isCut) found.push({ ...box, x: box.x + left, y: box.y + top });
      }
    }
  }
  return found;
}

const surestFirst = (boxes) => boxes.sort((a, b) => b.score - a.score);

/** Bubbles in reading order, then the places where the detector may have missed one, surest source first. */
async function analysePage(models, page) {
  const { boxes } = await readPage(models.reader, page);
  const items = [];
  const add = (box, kind, source) => {
    const clipped = clipBox(box, page);
    const isKnown = kind === 'possible' && items.some((item) => coverage(item.box, clipped) > 0.5);
    if (clipped && !isKnown) items.push({ kind, source, score: box.score ?? null, box: clipped });
  };
  // Two detections of one bubble pass the filter of the editor (IoU 0.9): the surer one is enough.
  const isDuplicate = (box) => boxes.some((other) => other.score > box.score && iou(other, box) > 0.7);
  for (const box of boxes.filter((candidate) => !isDuplicate(candidate))) add(box, 'bubble', 'detector');
  for (const box of surestFirst(await detectOnTiles(models.reader, page))) add(box, 'possible', 'enlarged view');
  for (const box of findDarkBubbles(toGray(page))) add(box, 'possible', 'dark bubble');
  for (const box of surestFirst(await detectBubbles(models.reader, page, WEAK_SCORE))) add(box, 'possible', 'weak detection');
  for (const item of items) Object.assign(item, await readArea(models, page, item.box));
  return { width: page.width, height: page.height, items };
}

const models = loadModels(workerData.models);
let queue = models.then(() => parentPort.postMessage({ ready: true }));

parentPort.on('message', ({ id, image, areas }) => {
  queue = queue.then(async () => {
    try {
      const page = await decodeImage(Buffer.from(image));
      let result;
      if (areas) {
        result = [];
        for (const area of areas) result.push(await readArea(await models, page, area));
      } else {
        result = await analysePage(await models, page);
      }
      parentPort.postMessage({ id, result });
    } catch (error) {
      parentPort.postMessage({ id, error: error.message });
    }
  });
});
