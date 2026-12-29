// Runs the ordering functions shared by the browser worker and the MCP server on fixed synthetic layouts and
// compares them with fixtures/feature_parity.json, which test_reading_order.py also reads.
// `--write` refreshes the fixture after a deliberate feature change.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const fixtureUrl = new URL('./fixtures/feature_parity.json', import.meta.url);
const workerUrl = new URL('../../frontend/src/lib/readerNet.js', import.meta.url);

const worker = fs.readFileSync(workerUrl, 'utf8');
function functionSource(name) {
    const start = worker.search(new RegExp(`^(?:export )?function ${name}\\(`, 'm'));
    assert.notEqual(start, -1, `${name} is no longer in the worker: update feature_parity.mjs`);
    return worker.slice(start, worker.indexOf('\n}', start) + 2).replace(/^export /, '');
}
const context = vm.createContext({});
vm.runInContext([
    'safeDiv', 'boxArea', 'boxRight', 'boxBottom', 'boxCenterX', 'boxCenterY', 'intersectionArea',
    'canonicalPanelPolygon', 'polygonArea', 'polygonDescriptor', 'panelPairFeatures',
    'normalizedBubbleDescriptor', 'bubblePairFeatures', 'pointSegmentDistance', 'signedPolygonDistance',
    'panelAssignmentStats', 'emptyAssignment', 'buildAssignmentInfo', 'chooseAssignmentDetailed',
].map(functionSource).join('\n'), context);

const page = { width: 1200, height: 1800 };
const panels = [
    { x: 620, y: 40, w: 540, h: 700, polygon: [[620, 60], [1160, 40], [1150, 740], [640, 700]] },
    { x: 30, y: 50, w: 560, h: 690 },
    { x: 100, y: 780, w: 1000, h: 900, polygon: [[1090, 1680], [100, 1600], [140, 790], [1100, 780]] },
    { x: 400, y: 900, w: 300, h: 300 },
];
const bubbles = [
    { x: 900, y: 100, w: 180, h: 220 },
    { x: 700, y: 380, w: 120, h: 90 },
    { x: 500, y: 1000, w: 80, h: 120 },
    { x: 1150, y: 1750, w: 60, h: 60 },
];

const call = (name, ...args) => JSON.parse(JSON.stringify(context[name](...args)));
const actual = {
    page,
    panels,
    bubbles,
    panel_pairs: [[0, 1], [1, 2], [2, 3]].map(([a, b]) => ({
        a, b, features: call('panelPairFeatures', panels[a], panels[b], page.width, page.height),
    })),
    bubble_pairs: [[0, 1, 0], [1, 0, 0], [2, 1, 2]].map(([a, b, panel]) => ({
        a, b, panel, features: call('bubblePairFeatures', bubbles[a], bubbles[b], page.width, page.height, panels[panel]),
    })),
    assignments: bubbles.map(bubble => {
        const { panelIndex, reason } = call('chooseAssignmentDetailed', page, bubble, panels);
        return { panel: panelIndex, reason };
    }),
};

if (process.argv.includes('--write')) {
    fs.writeFileSync(fixtureUrl, `${JSON.stringify(actual)}\n`);
    console.log('Fixture written.');
} else {
    assert.deepEqual(actual, JSON.parse(fs.readFileSync(fixtureUrl, 'utf8')), 'Worker features drifted from the fixture');
    console.log('Worker and fixture match.');
}
