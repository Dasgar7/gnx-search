/**
 * The search engine behind GNX Search 1.0.
 *
 * Bing gives the page list, Wikipedia gives a short factual answer when the
 * question is about a known thing. Everything is cached for a few minutes so a
 * second ask costs nothing.
 */

import { parseArchiveAudio, parseBingImages, parseBingResults, parseYouTubeVideos, type Source } from './parsers.js';

export type SearchPart = { text: string; url: string; score: number };
export type SearchAnswer = {
  query: string;
  answer: string;
  sources: Source[];
  parts: SearchPart[];
};

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

const TIMEOUT_MS = 9000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 200;

const cache = new Map<string, { at: number; value: unknown }>();

/** Read a URL as text. Throws on a network error, a timeout or a bad status. */
export async function fetchText(url: string, accept = 'text/html,application/json'): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': UA, accept, 'accept-language': 'en-US,en;q=0.9' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function cached<T>(key: string, run: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return Promise.resolve(hit.value as T);
  return run().then(value => {
    if (cache.size >= CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    cache.set(key, { at: Date.now(), value });
    return value;
  });
}

/** Web pages for a query. Empty list when the engine says no or is unreachable. */
export async function webResults(query: string, limit: number): Promise<Source[]> {
  return cached(`web:${limit}:${query.toLowerCase()}`, async () => {
    const html = await fetchText(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=en`);
    return parseBingResults(html, limit);
  });
}

/** A short Wikipedia summary for the question, or an empty string. */
export async function wikiAnswer(query: string): Promise<string> {
  return cached(`wiki:${query.toLowerCase()}`, async () => {
    const search = await fetchText(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=1`,
      'application/json',
    );
    let title = '';
    try {
      title = JSON.parse(search)?.query?.search?.[0]?.title ?? '';
    } catch {
      return '';
    }
    if (!title) return '';
    const words = query.toLowerCase().match(/[a-z]{4,}/g) ?? [];
    const titleText = title.toLowerCase();
    if (words.length && !words.some(word => titleText.includes(word))) return '';
    const summaryText = await fetchText(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`,
      'application/json',
    );
    try {
      const summary = JSON.parse(summaryText);
      const extract = typeof summary?.extract === 'string' ? summary.extract.trim() : '';
      return extract.split(/(?<=\.)\s+/).slice(0, 3).join(' ').slice(0, 700);
    } catch {
      return '';
    }
  });
}

/** The full answer for a question: text plus every page it came from. */
export async function search(query: string, limit = 8): Promise<SearchAnswer> {
  const clean = query.trim().slice(0, 400);
  if (!clean) return { query: '', answer: '', sources: [], parts: [] };

  const [pages, wiki] = await Promise.all([
    webResults(clean, limit).catch(() => [] as Source[]),
    wikiAnswer(clean).catch(() => ''),
  ]);

  const sources: Source[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    if (seen.has(page.url)) continue;
    seen.add(page.url);
    sources.push(page);
  }

  const parts: SearchPart[] = [];
  if (wiki) parts.push({ text: wiki, url: sources[0]?.url ?? 'https://en.wikipedia.org', score: 1 });
  sources.forEach((page, index) => {
    parts.push({
      text: page.snippet || page.title,
      url: page.url,
      score: Number(((sources.length - index) / (sources.length + 1)).toFixed(3)),
    });
  });

  const answer = wiki || sources.slice(0, 3).map(page => page.snippet).filter(Boolean).join(' ').slice(0, 700);

  return { query: clean, answer, sources, parts };
}

/** Pictures for a query. */
export async function images(query: string, limit = 12) {
  const html = await fetchText(`https://www.bing.com/images/search?q=${encodeURIComponent(query)}`);
  return parseBingImages(html, limit);
}

/** Videos for a query. */
export async function videos(query: string, limit = 12) {
  const html = await fetchText(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en`,
  );
  return parseYouTubeVideos(html, limit);
}

/** Free audio for a query, from the Internet Archive. */
export async function audio(query: string, limit = 12) {
  const url =
    'https://archive.org/advancedsearch.php?q=' +
    encodeURIComponent(`(${query}) AND mediatype:(audio)`) +
    '&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=creator&rows=' +
    Math.max(1, Math.min(limit, 50)) +
    '&page=1&output=json';
  const json = await fetchText(url, 'application/json');
  try {
    return parseArchiveAudio(JSON.parse(json), limit);
  } catch {
    return [];
  }
}

/** For the health check. */
export const engineName = 'gnx-search';
