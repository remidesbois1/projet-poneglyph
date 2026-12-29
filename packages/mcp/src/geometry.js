export const toBox = ([x, y, w, h]) => ({ x, y, w, h });
export const toArray = ({ x, y, w, h }) => [x, y, w, h];
const area = ({ w, h }) => w * h;

function intersection(a, b) {
  return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
}

export function iou(a, b) {
  const shared = intersection(a, b);
  return shared / (area(a) + area(b) - shared);
}

/** Share of the smaller box covered by the other one. */
export const coverage = (a, b) => intersection(a, b) / Math.min(area(a), area(b));

/** Integer box inside the page, or null when nothing is left of it. */
export function clipBox({ x, y, w, h }, page) {
  const left = Math.max(0, Math.round(x));
  const top = Math.max(0, Math.round(y));
  const right = Math.min(page.width, Math.round(x + w));
  const bottom = Math.min(page.height, Math.round(y + h));
  return right > left && bottom > top ? { x: left, y: top, w: right - left, h: bottom - top } : null;
}

export function growBox({ x, y, w, h }, margin, page) {
  return clipBox({ x: x - margin, y: y - margin, w: w + 2 * margin, h: h + 2 * margin }, page);
}

/** Pairs the boxes of two lists, best overlap first. Returns `[indexInA, indexInB]`. */
export function matchBoxes(a, b, minimum = 0.5) {
  const pairs = a.flatMap((first, i) => b.map((second, j) => ({ i, j, score: iou(first, second) })))
    .filter(({ score }) => score >= minimum)
    .sort((left, right) => right.score - left.score);
  const usedA = new Set();
  const usedB = new Set();
  return pairs.filter(({ i, j }) => {
    if (usedA.has(i) || usedB.has(j)) return false;
    usedA.add(i);
    usedB.add(j);
    return true;
  }).map(({ i, j }) => [i, j]);
}
