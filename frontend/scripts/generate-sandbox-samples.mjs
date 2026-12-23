// Draws the demonstration pages of the sandbox. Everything here is original work, published under the licence of
// this repository. The text is rasterised with the fonts of the machine that runs the script.
// Usage: node scripts/generate-sandbox-samples.mjs
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const OUTPUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'samples');
const WIDTH = 1000;
const HEIGHT = 1500;
const LINE_HEIGHT = 34;

const bubble = (x, y, lines, tailX, tailY) => {
    const rx = Math.max(...lines.map(line => line.length)) * 8.2 + 44;
    const ry = lines.length * 22 + 38;
    const first = y - ((lines.length - 1) * LINE_HEIGHT) / 2 + 10;
    const length = Math.hypot(tailX - x, tailY - y);
    const [ux, uy] = [(tailX - x) / length, (tailY - y) / length];
    // Starts at the centre of the bubble, so its visible base always sits on the outline, whatever the direction.
    const tail = (half, tip) => `M${x - uy * half} ${y + ux * half} L${x + ux * tip} ${y + uy * tip} L${x + uy * half} ${y - ux * half}Z`;
    return `<path d="${tail(46, length)}" fill="#fff" stroke="#111" stroke-width="5" stroke-linejoin="round"/>
    <ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="#fff" stroke="#111" stroke-width="5"/>
    <path d="${tail(43, length - 11)}" fill="#fff"/>
    ${lines.map((line, index) => `<text x="${x}" y="${first + index * LINE_HEIGHT}" text-anchor="middle" font-family="Comic Sans MS, Comic Neue, sans-serif" font-weight="700" font-size="27">${line}</text>`).join('')}`;
};

const EYES = {
    calm: '<circle cx="-22" cy="-8" r="8"/><circle cx="22" cy="-8" r="8"/><path d="M-14 16 h28" fill="none"/>',
    happy: '<path d="M-32 -4 q10 -16 20 0 M12 -4 q10 -16 20 0 M-18 12 q18 18 36 0" fill="none"/>',
    amazed: '<circle cx="-22" cy="-8" r="13" fill="#fff"/><circle cx="22" cy="-8" r="13" fill="#fff"/><circle cx="-22" cy="-8" r="4"/><circle cx="22" cy="-8" r="4"/><ellipse cx="0" cy="20" rx="8" ry="10"/>',
};

/** Pip, a box-shaped robot. */
const robot = (x, y, scale, mood) => `<g transform="translate(${x} ${y}) scale(${scale})" stroke="#111" stroke-width="5" fill="#111" stroke-linecap="round">
    <path d="M0 -52 v-30" fill="none"/><circle cx="0" cy="-90" r="9" fill="#fff"/>
    <rect x="-40" y="42" width="80" height="78" rx="12" fill="#d5d5d5"/>
    <path d="M-40 62 q-34 14 -30 50 M40 62 q34 14 30 50 M-20 120 v36 h-18 M20 120 v36 h18" fill="none"/>
    <rect x="-56" y="-52" width="112" height="94" rx="20" fill="#f4f4f4"/>${EYES[mood]}
    <circle cx="0" cy="80" r="12" fill="#fff"/></g>`;

/** Mousse, a round cat. */
const cat = (x, y, scale, mood) => `<g transform="translate(${x} ${y}) scale(${scale})" stroke="#111" stroke-width="5" fill="#111" stroke-linecap="round" stroke-linejoin="round">
    <path d="M56 92 q58 4 44 -58" fill="none" stroke-width="13"/>
    <ellipse cx="0" cy="84" rx="58" ry="56" fill="#3a3a3a"/>
    <path d="M-52 -14 L-46 -70 L-12 -46 H12 L46 -70 L52 -14 Q50 44 0 44 Q-50 44 -52 -14Z" fill="#fff"/>${EYES[mood]}
    <path d="M-48 10 h-32 M-46 22 l-30 10 M48 10 h32 M46 22 l30 10" fill="none" stroke-width="3"/></g>`;

const range = (count, draw) => Array.from({ length: count }, (_, index) => draw(index)).join('');
const rain = (x, y, w, h) => range(70, i => {
    const dropX = x + (i * 97) % w;
    const dropY = y + (i * 173) % h;
    return `<path d="M${dropX} ${dropY} l-10 42" stroke="#777" stroke-width="3"/>`;
});
const stars = (x, y, w, h) => range(60, i => `<circle cx="${x + (i * 131) % w}" cy="${y + (i * 211) % h}" r="${1.5 + (i % 4)}" fill="#fff"/>`);
const rays = (x, y) => range(36, i => `<path d="M${x} ${y} L${x + 1400 * Math.cos(i * 0.1745)} ${y + 1400 * Math.sin(i * 0.1745)}" stroke="#bbb" stroke-width="${3 + (i % 3) * 3}"/>`);
const hill = (y, fill) => `<path d="M0 ${y} Q260 ${y - 190} 520 ${y - 40} T1000 ${y - 90} V${HEIGHT} H0Z" fill="${fill}" stroke="#111" stroke-width="5"/>`;

let clipId = 0;
const panel = (x, y, w, h, background, content) => {
    clipId += 1;
    return `<clipPath id="p${clipId}"><rect x="${x}" y="${y}" width="${w}" height="${h}"/></clipPath>
    <g clip-path="url(#p${clipId})"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${background}"/>${content}</g>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#111" stroke-width="8"/>`;
};

const PAGES = [
    panel(40, 40, 920, 440, '#cfcfcf', hill(430, '#8d8d8d') + rain(40, 40, 920, 440) + robot(260, 320, 0.95, 'calm')
        + bubble(640, 170, ['Encore de la pluie…', 'Mes boulons vont rouiller !'], 350, 270))
    + panel(40, 510, 440, 460, '#ececec', rain(40, 510, 440, 460) + cat(260, 830, 1.05, 'calm') + bubble(260, 620, ['Viens t’abriter', 'sous mon arbre.'], 262, 760))
    + panel(510, 510, 450, 460, '#fff', rays(735, 830) + robot(735, 850, 1.1, 'amazed') + bubble(735, 610, ['Un chat', 'qui parle ?!'], 735, 730))
    + panel(40, 1000, 920, 460, '#dedede', `<path d="M690 1460 V1180" stroke="#444" stroke-width="54"/><ellipse cx="690" cy="1110" rx="300" ry="120" fill="#6d6d6d" stroke="#111" stroke-width="5"/>`
        + cat(570, 1310, 0.9, 'happy') + robot(810, 1310, 0.85, 'happy') + bubble(270, 1130, ['Je m’appelle Mousse.', 'Et toi ?'], 490, 1260) + bubble(230, 1350, ['Moi, c’est Pip !'], 420, 1420)),

    panel(40, 40, 440, 640, '#1c1c1c', stars(40, 40, 440, 640) + `<path d="M40 680 V560 Q260 500 480 580 V680Z" fill="#555"/>` + robot(260, 500, 0.95, 'calm') + bubble(260, 190, ['Tu entends', 'ce signal ?'], 262, 380))
    + panel(510, 40, 450, 300, '#fff', rays(735, 190) + `<text x="735" y="225" text-anchor="middle" font-family="Impact, sans-serif" font-size="110" fill="#111" transform="rotate(-8 735 190)">BIP BIP</text>`)
    + panel(510, 370, 450, 310, '#e2e2e2', cat(800, 570, 0.85, 'amazed') + bubble(660, 455, ['Il vient', 'de la montagne.'], 740, 550))
    + panel(40, 710, 920, 750, '#2b2b2b', stars(40, 710, 920, 420) + `<path d="M180 1460 L560 850 L700 1050 L780 960 L1040 1460Z" fill="#9a9a9a" stroke="#111" stroke-width="6"/><path d="M560 850 L490 962 L548 940 L590 980 L632 953Z" fill="#fff" stroke="#111" stroke-width="5"/>`
        + robot(190, 1290, 0.8, 'happy') + cat(350, 1330, 0.7, 'happy') + bubble(270, 850, ['Alors, en route !', 'On part cette nuit.'], 215, 1170) + bubble(720, 1290, ['Prends une écharpe.'], 440, 1310)),

    panel(40, 40, 920, 380, '#f2f2f2', hill(400, '#bdbdbd') + robot(330, 270, 0.75, 'calm') + cat(190, 300, 0.6, 'calm') + bubble(670, 150, ['Plus que cent marches.', 'Courage, Mousse !'], 410, 240))
    + panel(40, 450, 450, 480, '#d8d8d8', cat(265, 790, 1.05, 'calm') + bubble(265, 570, ['Tu as dit ça', 'il y a mille marches.'], 265, 710))
    + panel(520, 450, 440, 480, '#1c1c1c', stars(520, 450, 440, 480) + `<path d="M740 900 V640" stroke="#ddd" stroke-width="16"/><path d="M640 640 Q740 740 840 640Z" fill="#eee" stroke="#111" stroke-width="5"/><circle cx="740" cy="610" r="18" fill="#fff"/>` + bubble(740, 535, ['Une antenne !'], 740, 588))
    + panel(40, 960, 920, 500, '#fff', rays(500, 1290) + robot(370, 1260, 1, 'happy') + cat(640, 1290, 0.95, 'happy') + bubble(240, 1050, ['C’était donc toi,', 'le signal ?'], 330, 1140) + bubble(740, 1070, ['Quelqu’un nous répond !'], 660, 1190)),
];

await mkdir(OUTPUT, { recursive: true });
await Promise.all(PAGES.map((content, index) => sharp(Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}"><rect width="100%" height="100%" fill="#fff"/>${content}</svg>`,
)).webp({ quality: 88 }).toFile(join(OUTPUT, `planche-${index + 1}.webp`))));
