const ort = require('onnxruntime-web');
const sharp = require('sharp');
const path = require('path');
const fs = require('fs');

async function main() {
  const args = process.argv.slice(2);
  const imgPath = args[0];
  const conf = parseFloat(args[1] || '0.20');
  const iou = parseFloat(args[2] || '0.75');
  const pad = parseInt(args[3] || '2');

  if (!imgPath || !fs.existsSync(imgPath)) {
    console.log(JSON.stringify({ error: 'Image file not found: ' + imgPath, boxes: [] }));
    return;
  }

  const modelPath = path.join(__dirname, 'models', 'bubble_line_detector_yolo26n.onnx');
  const session = await ort.InferenceSession.create(modelPath);

  const img = sharp(imgPath);
  const meta = await img.metadata();
  const imgW = meta.width;
  const imgH = meta.height;

  const targetSize = 1024;
  const scale = Math.min(targetSize / imgW, targetSize / imgH);
  const newW = Math.round(imgW * scale);
  const newH = Math.round(imgH * scale);
  const padX = (targetSize - newW) / 2;
  const padY = (targetSize - newH) / 2;

  const resized = await img.resize(newW, newH, { fit: 'fill' }).toBuffer();
  const canvas = await sharp({
    create: {
      width: targetSize,
      height: targetSize,
      channels: 3,
      background: { r: 128, g: 128, b: 128 }
    }
  }).composite([{ input: resized, left: Math.round(padX), top: Math.round(padY) }]).raw().toBuffer();

  const pixelCount = targetSize * targetSize;
  const data = new Float32Array(3 * pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    data[i] = canvas[i * 3] / 255.0;
    data[pixelCount + i] = canvas[i * 3 + 1] / 255.0;
    data[2 * pixelCount + i] = canvas[i * 3 + 2] / 255.0;
  }

  const tensor = new ort.Tensor('float32', data, [1, 3, targetSize, targetSize]);
  const result = await session.run({ images: tensor });
  const raw = result.output0.data;

  const boxes = [];
  for (let i = 0; i < raw.length; i += 6) {
    const score = raw[i + 4];
    if (score < conf) continue;

    let x1 = Math.max(0, Math.min((raw[i] - padX) / scale, imgW));
    let y1 = Math.max(0, Math.min((raw[i + 1] - padY) / scale, imgH));
    let x2 = Math.max(0, Math.min((raw[i + 2] - padX) / scale, imgW));
    let y2 = Math.max(0, Math.min((raw[i + 3] - padY) / scale, imgH));

    x1 = Math.max(0, x1 - pad);
    y1 = Math.max(0, y1 - pad);
    x2 = min(imgW, x2 + pad);
    y2 = min(imgH, y2 + pad);

    const w = x2 - x1;
    const h = y2 - y1;
    if (w >= 3 && h >= 3) {
      boxes.push({
        id: 'line_' + (boxes.length + 1),
        x1: Math.round(x1),
        y1: Math.round(y1),
        x2: Math.round(x2),
        y2: Math.round(y2),
        conf: Number(score.toFixed(3))
      });
    }
  }

  // Deduplicate
  const kept = [];
  const sorted = [...boxes].sort((a, b) => b.conf - a.conf);
  for (const b of sorted) {
    let overlap = false;
    for (const k of kept) {
      const xA = Math.max(b.x1, k.x1);
      const yA = Math.max(b.y1, k.y1);
      const xB = Math.min(b.x2, k.x2);
      const yB = Math.min(b.y2, k.y2);
      const inter = Math.max(0, xB - xA) * Math.max(0, yB - yA);
      const union = (b.x2 - b.x1) * (b.y2 - b.y1) + (k.x2 - k.x1) * (k.y2 - k.y1) - inter;
      if (union > 0 && inter / union >= iou) {
        overlap = true;
        break;
      }
    }
    if (!overlap) kept.push(b);
  }

  kept.sort((a, b) => (a.y1 + a.y2) / 2 - (b.y1 + b.y2) / 2);
  console.log(JSON.stringify({ status: 'ok', boxes: kept }));
}

function min(a, b) { return a < b ? a : b; }

main().catch(err => {
  console.log(JSON.stringify({ error: err.message, boxes: [] }));
});

