const sharp = require('sharp');

// Few sizes, so varying the width cannot flood the cache or the processor.
const THUMBNAIL_WIDTHS = [160, 320, 640, 1280];
const DEFAULT_THUMBNAIL_WIDTH = 640;
const PAGE_MINIATURE_HEIGHT = 128;
const PAGE_MINIATURE_WIDTH = 192;

// Snaps to the nearest allowed width, the larger one on a tie.
function getThumbnailWidth(value, fallback = DEFAULT_THUMBNAIL_WIDTH) {
  const parsed = Number.parseInt(value, 10);
  const requested = Number.isFinite(parsed) ? parsed : fallback;
  return THUMBNAIL_WIDTHS.reduce((best, width) => (
    Math.abs(width - requested) <= Math.abs(best - requested) ? width : best
  ));
}

async function createImageThumbnail(imageBuffer, { width = DEFAULT_THUMBNAIL_WIDTH, quality = 72 } = {}) {
  if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
    throw new Error('An image buffer is required to create a thumbnail');
  }

  return sharp(imageBuffer, { failOn: 'none' })
    .rotate()
    .resize({
      width: getThumbnailWidth(width),
      fit: 'inside',
      withoutEnlargement: true,
      kernel: sharp.kernel.lanczos3,
    })
    .avif({
      quality,
      effort: 1,
      chromaSubsampling: '4:4:4',
    })
    .toBuffer();
}

// Public, unblurred previews must always be reduced here, never just in CSS.
// Fixed bounds also cover double spreads and unusually tall pages.
async function createPageMiniature(imageBuffer) {
  if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
    throw new Error('An image buffer is required to create a miniature');
  }

  return sharp(imageBuffer, { failOn: 'none' })
    .rotate()
    .resize({
      width: PAGE_MINIATURE_WIDTH,
      height: PAGE_MINIATURE_HEIGHT,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .avif({ quality: 50, effort: 1 })
    .toBuffer();
}

module.exports = {
  DEFAULT_THUMBNAIL_WIDTH,
  THUMBNAIL_WIDTHS,
  getThumbnailWidth,
  createImageThumbnail,
  PAGE_MINIATURE_HEIGHT,
  PAGE_MINIATURE_WIDTH,
  createPageMiniature,
};
