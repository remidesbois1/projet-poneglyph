/**
 * Pixel analysis of a gray page (`{ data, width, height }`): the text the bubble detector misses,
 * and the frames that cut a letter. Thresholds were set on the 331 bubbles of chapters 87 and 88.
 */
import { growBox } from '../geometry.js';

const DARK = 110;
const LIGHT = 145;

/** Connected components of a mask, with their pixels. */
function components(mask, width, height, { diagonal }) {
  const seen = new Uint8Array(mask.length);
  const found = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    const pixels = [start];
    seen[start] = 1;
    let [x0, y0, x1, y1] = [width, height, 0, 0];
    for (let index = 0; index < pixels.length; index += 1) {
      const y = Math.floor(pixels[index] / width);
      const x = pixels[index] - y * width;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if ((!dx && !dy) || (!diagonal && dx && dy)) continue;
          if (x + dx < 0 || y + dy < 0 || x + dx >= width || y + dy >= height) continue;
          const next = (y + dy) * width + x + dx;
          if (mask[next] && !seen[next]) {
            seen[next] = 1;
            pixels.push(next);
          }
        }
      }
    }
    found.push({ pixels, x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 });
  }
  return found;
}

function hullArea(points) {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (ordered) => {
    const chain = [];
    for (const point of ordered) {
      while (chain.length > 1 && cross(chain.at(-2), chain.at(-1), point) <= 0) chain.pop();
      chain.push(point);
    }
    return chain.slice(0, -1);
  };
  const hull = [...half(points), ...half([...points].reverse())];
  return Math.abs(hull.reduce((sum, [x, y], i) => {
    const [nextX, nextY] = hull[(i + 1) % hull.length];
    return sum + x * nextY - y * nextX;
  }, 0)) / 2;
}

/** Black speech bubbles with white letters: the detector was trained on white ones and skips most of them. */
export function findDarkBubbles({ data, width, height }) {
  const isDark = (index) => data[index] < DARK;
  // One pixel of erosion separates a bubble from the thin lines that touch it.
  const mask = new Uint8Array(data.length);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      mask[i] = isDark(i) && isDark(i - 1) && isDark(i + 1) && isDark(i - width) && isDark(i + width) ? 1 : 0;
    }
  }
  return components(mask, width, height, { diagonal: false }).filter(({ pixels, x, y, w, h }) => {
    if (pixels.length < 1200 || w < 35 || h < 25 || w > 420 || h > 420) return false;
    const [outerWidth, outerHeight] = [w + 2, h + 2];
    const background = new Uint8Array(outerWidth * outerHeight).fill(1);
    const extremes = new Map();
    for (const pixel of pixels) {
      const row = Math.floor(pixel / width) - y;
      const column = pixel % width - x;
      background[(row + 1) * outerWidth + column + 1] = 0;
      const [left, right] = extremes.get(row) ?? [column, column];
      extremes.set(row, [Math.min(left, column), Math.max(right, column)]);
    }
    const holes = components(background, outerWidth, outerHeight, { diagonal: true });
    const outside = holes.find((hole) => hole.x === 0 && hole.y === 0);
    const letters = holes.filter((hole) => hole !== outside && hole.pixels.length >= 20 && hole.h >= 7);
    const filled = background.length - outside.pixels.length;
    const outline = [...extremes].flatMap(([row, [left, right]]) => [[left, row], [right + 1, row], [left, row + 1], [right + 1, row + 1]]);
    const ink = letters.reduce((sum, letter) => sum + letter.pixels.length, 0) / filled;
    return letters.length >= 2 && filled / hullArea(outline) > 0.8 && ink > 0.15 && ink < 0.55;
  }).map(({ x, y, w, h }) => ({ x, y, w, h }));
}

const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Smallest frame that also holds the letters cut by `box`, or null when no letter is cut. */
export function findCutLetters(page, box) {
  const zone = growBox(box, Math.max(14, Math.round(Math.min(box.w, box.h) * 0.45)), page);
  const inside = [];
  for (let y = box.y; y < box.y + box.h; y += 2) {
    for (let x = box.x; x < box.x + box.w; x += 2) inside.push(page.data[y * page.width + x]);
  }
  const isWhiteOnBlack = median(inside) < DARK;
  const mask = new Uint8Array(zone.w * zone.h);
  for (let y = 0; y < zone.h; y += 1) {
    for (let x = 0; x < zone.w; x += 1) {
      const value = page.data[(y + zone.y) * page.width + x + zone.x];
      mask[y * zone.w + x] = (isWhiteOnBlack ? value > LIGHT : value < DARK) ? 1 : 0;
    }
  }
  const frame = { left: box.x - zone.x, top: box.y - zone.y, right: box.x - zone.x + box.w, bottom: box.y - zone.y + box.h };
  const isInFrame = (pixel) => {
    const y = Math.floor(pixel / zone.w);
    const x = pixel - y * zone.w;
    return x >= frame.left && x < frame.right && y >= frame.top && y < frame.bottom;
  };
  const shapes = components(mask, zone.w, zone.h, { diagonal: true })
    .filter(({ pixels }) => pixels.length >= 12)
    .map((shape) => ({
      ...shape,
      overflow: Math.max(frame.left - shape.x, frame.top - shape.y, shape.x + shape.w - frame.right, shape.y + shape.h - frame.bottom),
      share: shape.pixels.filter(isInFrame).length / shape.pixels.length,
    }));
  const wholeSizes = shapes.filter(({ overflow }) => overflow <= 0).map(({ pixels }) => pixels.length);
  const letterSize = wholeSizes.length ? median(wholeSizes) : 0;
  // Outlines and hatching also cross a frame: they leave the zone, or are thin for their size.
  const cut = shapes.filter(({ pixels, x, y, w, h, overflow, share }) => overflow >= 3 && share >= 0.3
    && x > 0 && y > 0 && x + w < zone.w && y + h < zone.h
    && pixels.length >= Math.max(25, letterSize * 0.5) && pixels.length / (w * h) >= 0.3);
  if (!cut.length) return null;
  const margin = 5;
  const left = Math.min(box.x, ...cut.map(({ x }) => zone.x + x - margin));
  const top = Math.min(box.y, ...cut.map(({ y }) => zone.y + y - margin));
  const right = Math.max(box.x + box.w, ...cut.map(({ x, w }) => zone.x + x + w + margin));
  const bottom = Math.max(box.y + box.h, ...cut.map(({ y, h }) => zone.y + y + h + margin));
  return growBox({ x: left, y: top, w: right - left, h: bottom - top }, 0, page);
}
