const sharp = require('sharp');

// Blurring happens at a fixed small width, so a page is equally unreadable whatever the scan size.
const BLUR_WIDTH = 640;
const BLUR_SIGMA_RATIO = 0.0125;
const REVEAL_PADDING_RATIO = 0.005;
const MIN_REVEAL_PADDING = 6;

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function toFiniteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function getBubbleRevealBoxes(bubbles, imageWidth, imageHeight) {
  if (!imageWidth || !imageHeight) return [];

  const padding = Math.max(
    MIN_REVEAL_PADDING,
    Math.round(Math.min(imageWidth, imageHeight) * REVEAL_PADDING_RATIO)
  );

  return (bubbles || [])
    .map((bubble) => {
      const x = toFiniteNumber(bubble.x);
      const y = toFiniteNumber(bubble.y);
      const w = toFiniteNumber(bubble.w);
      const h = toFiniteNumber(bubble.h);

      if (x === null || y === null || w === null || h === null || w <= 0 || h <= 0) {
        return null;
      }

      const left = clamp(Math.floor(x - padding), 0, imageWidth - 1);
      const top = clamp(Math.floor(y - padding), 0, imageHeight - 1);
      const right = clamp(Math.ceil(x + w + padding), left + 1, imageWidth);
      const bottom = clamp(Math.ceil(y + h + padding), top + 1, imageHeight);

      return {
        left,
        top,
        width: right - left,
        height: bottom - top
      };
    })
    .filter(Boolean);
}

// The preview keeps the size of the original: bubble coordinates are expressed in its pixels.
async function createPublicPreviewImage(imageBuffer, bubbles) {
  const { data: pixels, info } = await sharp(imageBuffer)
    .rotate()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  const raw = { width: info.width, height: info.height, channels: info.channels };

  const revealComposites = await Promise.all(
    getBubbleRevealBoxes(bubbles, raw.width, raw.height).map(async (box) => ({
      input: await sharp(pixels, { raw }).extract(box).toBuffer(),
      raw: { width: box.width, height: box.height, channels: raw.channels },
      left: box.left,
      top: box.top
    }))
  );

  const blurWidth = Math.min(BLUR_WIDTH, raw.width);
  const blurred = await sharp(pixels, { raw })
    .resize({ width: blurWidth })
    .blur(Math.max(0.3, blurWidth * BLUR_SIGMA_RATIO))
    .toBuffer({ resolveWithObject: true });

  return sharp(blurred.data, {
    raw: { width: blurred.info.width, height: blurred.info.height, channels: blurred.info.channels }
  })
    .resize({ width: raw.width, height: raw.height, fit: 'fill' })
    .composite(revealComposites)
    .avif({
      quality: 45,
      effort: 1,
      chromaSubsampling: '4:2:0'
    })
    .toBuffer();
}

module.exports = {
  createPublicPreviewImage,
  getBubbleRevealBoxes
};
