import { createCanvas, loadImage } from '@napi-rs/canvas';

const LABEL_FONT = 'bold 15px sans-serif';
const LABEL_HEIGHT = 19;
const STYLES = {
  saved: { color: '#0a8f3c', dash: [] },
  draft: { color: '#e06c00', dash: [] },
  possible: { color: '#b000c8', dash: [7, 4] },
};

export async function decodeImage(buffer) {
  const image = await loadImage(buffer);
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext('2d').drawImage(image, 0, 0);
  return canvas;
}

export async function toJpeg(canvas, { maxWidth = Infinity, quality = 88 } = {}) {
  let output = canvas;
  if (canvas.width > maxWidth) {
    output = createCanvas(maxWidth, Math.round(canvas.height * maxWidth / canvas.width));
    const context = output.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(canvas, 0, 0, output.width, output.height);
  }
  return output.encode('jpeg', quality);
}

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Labels stay outside every frame when they can: they must never hide the text to check. */
function placeLabel(box, width, page, obstacles) {
  const spots = [
    { x: box.x, y: box.y - LABEL_HEIGHT },
    { x: box.x + box.w - width, y: box.y - LABEL_HEIGHT },
    { x: box.x - width, y: box.y },
    { x: box.x + box.w, y: box.y },
    { x: box.x, y: box.y + box.h },
    { x: box.x + box.w - width, y: box.y + box.h },
  ].map((spot) => ({ ...spot, w: width, h: LABEL_HEIGHT }))
    .filter(({ x, y }) => x >= 0 && y >= 0 && x + width <= page.width && y + LABEL_HEIGHT <= page.height);
  return spots.find((spot) => !obstacles.some((obstacle) => overlaps(spot, obstacle)))
    ?? spots[0] ?? { x: Math.max(0, box.x), y: Math.max(0, box.y), w: width, h: LABEL_HEIGHT };
}

/** Copy of the page with a numbered frame around each mark: `{ label, box, kind }`. */
export function drawMarks(page, marks) {
  const canvas = createCanvas(page.width, page.height);
  const context = canvas.getContext('2d');
  context.drawImage(page, 0, 0);
  context.font = LABEL_FONT;
  context.textBaseline = 'middle';
  const obstacles = marks.map(({ box }) => box);
  for (const { label, box, kind } of marks) {
    const { color, dash } = STYLES[kind];
    context.strokeStyle = color;
    context.lineWidth = 2;
    context.setLineDash(dash);
    context.strokeRect(box.x - 1, box.y - 1, box.w + 2, box.h + 2);
    const spot = placeLabel(box, Math.ceil(context.measureText(label).width) + 8, page, obstacles);
    obstacles.push(spot);
    context.fillStyle = color;
    context.fillRect(spot.x, spot.y, spot.w, spot.h);
    context.fillStyle = '#fff';
    context.fillText(label, spot.x + 4, spot.y + LABEL_HEIGHT / 2);
  }
  return canvas;
}

/** Puts images side by side in cells of the same size, each under its caption. */
export function drawSheet(cells, { columns, cellWidth, cellHeight }) {
  const gap = 8;
  const captionHeight = 22;
  const used = Math.min(columns, cells.length);
  const rows = Math.ceil(cells.length / columns);
  const canvas = createCanvas(used * (cellWidth + gap) + gap, rows * (cellHeight + captionHeight + gap) + gap);
  const context = canvas.getContext('2d');
  context.fillStyle = '#555';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.font = LABEL_FONT;
  context.textBaseline = 'middle';
  context.imageSmoothingQuality = 'high';
  cells.forEach(({ caption, image, area, frame }, index) => {
    const source = area ?? { x: 0, y: 0, w: image.width, h: image.height };
    const left = gap + (index % columns) * (cellWidth + gap);
    const top = gap + Math.floor(index / columns) * (cellHeight + captionHeight + gap);
    context.fillStyle = '#fff';
    context.fillText(caption, left + 2, top + captionHeight / 2);
    const scale = Math.min(cellWidth / source.w, cellHeight / source.h);
    const y = top + captionHeight;
    context.drawImage(image, source.x, source.y, source.w, source.h, left, y, source.w * scale, source.h * scale);
    if (frame) {
      context.strokeStyle = STYLES.draft.color;
      context.lineWidth = 2;
      context.strokeRect(left + (frame.x - source.x) * scale, y + (frame.y - source.y) * scale, frame.w * scale, frame.h * scale);
    }
  });
  return canvas;
}

export function toGray(canvas) {
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const gray = new Uint8Array(canvas.width * canvas.height);
  for (let i = 0; i < gray.length; i += 1) gray[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
  return { data: gray, width: canvas.width, height: canvas.height };
}
