import test from 'node:test';
import assert from 'node:assert/strict';
import { bestSentences, htmlToText, queryWords, scoreSentence, sentences } from '../src/engine.js';

test('queryWords keeps numbers and drops question words', () => {
  assert.deepEqual(queryWords('Who won the 2022 FIFA World Cup?'), ['won', '2022', 'fifa', 'world', 'cup']);
});

test('htmlToText drops scripts, navigation and entities', () => {
  const html = '<html><head><style>.a{color:red}</style></head><body><nav>Home</nav><script>x()</script><p>Paris &amp; Lyon</p></body></html>';
  assert.equal(htmlToText(html), 'Paris & Lyon');
});

test('scoreSentence prefers the sentence that answers the question', () => {
  const words = queryWords('Who won the 2022 FIFA World Cup?');
  const good = scoreSentence('Argentina won the 2022 FIFA World Cup final on penalties against France.', 'Who won the 2022 FIFA World Cup?', words);
  const bad = scoreSentence('Retrieved 18 December 2022. Read more about the 2022 FIFA World Cup.', 'Who won the 2022 FIFA World Cup?', words);
  assert.ok(good > bad, `expected ${good} > ${bad}`);
});

test('bestSentences reads the real page text', () => {
  const html = '<html><body><nav>Menu</nav><article><p>Argentina won the 2022 FIFA World Cup final against France on penalties.</p><p>The weather was cold in Qatar during the 2022 FIFA World Cup tournament.</p><p>Subscribe to read more.</p></article></body></html>';
  const picked = bestSentences(html, 'Who won the 2022 FIFA World Cup?', 2);
  assert.ok(picked[0]?.includes('Argentina'), 'first sentence names the winner');
  assert.ok(!picked.some(p => p.includes('Subscribe')));
});

test('sentences drops short fragments', () => {
  const out = sentences('Short. This is a proper sentence with enough words to count as a real sentence for the answer.');
  assert.equal(out.length, 1);
});
