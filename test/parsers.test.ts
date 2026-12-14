import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBingImages, parseBingResults, parseYouTubeVideos, plainText, siteOf } from '../src/parsers.js';

test('plainText drops tags and decodes entities', () => {
  assert.equal(plainText('<p>Monaco &amp; <b>Le Mans</b></p>'), 'Monaco & Le Mans');
});

test('siteOf gives the bare host', () => {
  assert.equal(siteOf('https://www.formula1.com/en/racing/2026.html'), 'formula1.com');
});

test('parseBingResults reads title, real url and snippet', () => {
  const html = `
    <li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=a1aHR0cHM6Ly93d3cuZm9ybXVsYTEuY29tL3Jlc3VsdA&amp;ntb=1">Race result</a></h2>
      <p class="b_lineclamp4 b_algoSlug">Max Verstappen won the race in Monaco.</p></li>
    <li class="b_algo"><h2><a href="https://example.com/story">Story &amp; more</a></h2>
      <p class="b_lineclamp4">Another report.</p></li>`;
  const out = parseBingResults(html, 5);
  assert.equal(out.length, 2);
  assert.equal(out[0]!.title, 'Race result');
  assert.equal(out[0]!.url, 'https://www.formula1.com/result');
  assert.equal(out[0]!.snippet, 'Max Verstappen won the race in Monaco.');
  assert.equal(out[1]!.title, 'Story & more');
});

test('parseBingResults skips duplicate urls', () => {
  const html = `
    <li class="b_algo"><h2><a href="https://example.com/a">A</a></h2><p>One.</p></li>
    <li class="b_algo"><h2><a href="https://example.com/a">A again</a></h2><p>Two.</p></li>`;
  assert.equal(parseBingResults(html, 5).length, 1);
});

test('parseBingImages reads the m attribute json', () => {
  const html = `<a class="iusc" style="height:180px" m="{&quot;murl&quot;:&quot;https://img.example.com/a.jpg&quot;,&quot;turl&quot;:&quot;https://thumb.example.com/a.jpg&quot;,&quot;purl&quot;:&quot;https://www.example.com/page&quot;,&quot;t&quot;:&quot;Monaco&quot;}">x</a>`;
  const out = parseBingImages(html, 3);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.image, 'https://img.example.com/a.jpg');
  assert.equal(out[0]!.site, 'example.com');
  assert.equal(out[0]!.title, 'Monaco');
});

test('parseYouTubeVideos builds watch links', () => {
  const html = `{"videoRenderer":{"videoId":"abc123XYZ_","thumbnail":{},"title":{"runs":[{"text":"Race Highlights"}]}}}`;
  const out = parseYouTubeVideos(html, 3);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.url, 'https://www.youtube.com/watch?v=abc123XYZ_');
  assert.equal(out[0]!.title, 'Race Highlights');
});
