import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenizeLineStateful, type MultiLineState } from '../syntax';
import { getCanvasPalette } from '../canvasTheme';

test('tokenizeLineStateful preserves multi-line block comment state', () => {
  const state: MultiLineState = { inBlockComment: false, pyTripleQuote: null };
  const commentColor = getCanvasPalette('dark').syntax.comment;

  const line1 = tokenizeLineStateful('const a = 1; /* start comment', 'typeScript', 'dark', state);
  assert.equal(state.inBlockComment, true);
  assert.equal(line1.at(-1)?.color, commentColor);

  const line2 = tokenizeLineStateful('still inside comment', 'typeScript', 'dark', state);
  assert.equal(state.inBlockComment, true);
  assert.equal(line2.length, 1);
  assert.equal(line2[0].color, commentColor);

  const line3 = tokenizeLineStateful('end */ const b = 2;', 'typeScript', 'dark', state);
  assert.equal(state.inBlockComment, false);
  assert.equal(line3[0].color, commentColor);
  assert.ok(line3.some((t) => t.text.trim() === 'const'));
});

test('tokenizeLineStateful preserves Python triple-quoted docstring state', () => {
  const state: MultiLineState = { inBlockComment: false, pyTripleQuote: null };
  const strColor = getCanvasPalette('dark').syntax.string;

  tokenizeLineStateful('"""Module docstring', 'python', 'dark', state);
  assert.equal(state.pyTripleQuote, '"""');

  const mid = tokenizeLineStateful('Second line of docstring', 'python', 'dark', state);
  assert.equal(state.pyTripleQuote, '"""');
  assert.equal(mid[0].color, strColor);

  tokenizeLineStateful('Closing line"""', 'python', 'dark', state);
  assert.equal(state.pyTripleQuote, null);
});
