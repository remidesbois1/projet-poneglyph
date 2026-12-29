import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { toGray } from '../src/images.js';
import { findCutLetters, findDarkBubbles } from '../src/ocr/ink.js';

function draw(paint) {
  const canvas = createCanvas(400, 400);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, 400, 400);
  paint(context);
  return toGray(canvas);
}
const ellipse = (context, color) => {
  context.fillStyle = color;
  context.beginPath();
  context.ellipse(200, 200, 60, 40, 0, 0, 2 * Math.PI);
  context.fill();
};
const letters = (context, color) => {
  context.fillStyle = color;
  for (const x of [165, 185, 205, 225]) context.fillRect(x, 185, 12, 30);
};

test('a black bubble with white letters is found, a plain black shape is not', () => {
  const [bubble, ...others] = findDarkBubbles(draw((context) => { ellipse(context, '#000'); letters(context, '#fff'); }));
  assert.deepEqual(others, []);
  assert.ok(Math.abs(bubble.x - 141) <= 2 && Math.abs(bubble.w - 118) <= 3, JSON.stringify(bubble));
  assert.deepEqual(findDarkBubbles(draw((context) => ellipse(context, '#000'))), []);
  assert.deepEqual(findDarkBubbles(draw((context) => letters(context, '#000'))), []);
});

for (const [name, background, ink] of [['black on white', '#fff', '#000'], ['white on black', '#000', '#fff']]) {
  test(`a frame that cuts a letter is widened (${name})`, () => {
    const page = draw((context) => { ellipse(context, background); letters(context, ink); });
    assert.equal(findCutLetters(page, { x: 158, y: 178, w: 86, h: 44 }), null);
    const wider = findCutLetters(page, { x: 158, y: 196, w: 86, h: 26 });
    assert.ok(wider.y < 185 && wider.y + wider.h >= 215, JSON.stringify(wider));
  });
}

test('an outline crossing the frame is not a cut letter', () => {
  const page = draw((context) => {
    letters(context, '#000');
    context.lineWidth = 2;
    context.beginPath();
    context.ellipse(200, 200, 58, 30, 0, 0, 2 * Math.PI);
    context.stroke();
  });
  assert.equal(findCutLetters(page, { x: 158, y: 175, w: 86, h: 50 }), null);
});
