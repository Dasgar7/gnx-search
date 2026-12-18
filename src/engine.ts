/**
 * The search engine behind GNX Search 1.0.
 *
 * The result feed and the news feed give the pages, Wikipedia gives a short
 * factual answer when the question is about a known thing, and the top pages
 * are read for real text so the answer comes from what the page says, not
 * from its title. Everything is cached for a few minutes so a second ask
 * costs nothing.
 */

import { parseArchiveAudio, parseBingImages, parseYouTubeVideos, type Source } from './parsers.js';
import { isBingBlockPage, parseFeedItems, stripPublisher } from './rss.js';

/** A page plus the publisher host, which the app shows as the site. */
export type Page = Source & { site?: string };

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
const PAGE_TIMEOUT_MS = 7000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 200;

const cache = new Map<string, { at: number; value: unknown }>();

/** Read a URL as text. Throws on a network error, a timeout or a bad status. */
export async function fetchText(url: string, accept = 'text/html,application/json', ms = TIMEOUT_MS): Promise<string> {
  const attempt = async (): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      return await fetch(url, {
        headers: { 'user-agent': UA, accept, 'accept-language': 'en-US,en;q=0.9' },
        signal: controller.signal,
        redirect: 'follow',
      });
    } finally {
      clearTimeout(timer);
    }
  };
  let res = await attempt();
  // Wikipedia and the feeds rate-limit a busy server now and then: back off and retry.
  for (let wait = 600; (res.status === 429 || res.status >= 500) && wait <= 2400; wait *= 2) {
    await new Promise(resolve => setTimeout(resolve, wait));
    res = await attempt();
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return await res.text();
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

/** Bing's result feed for a query, without the pages it serves when blocked. */
async function bingFeed(query: string, limit: number): Promise<Page[]> {
  const xml = await fetchText(
    `https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss&count=${Math.max(limit, 8)}`,
    'application/rss+xml,text/xml',
  );
  const aboutBing = /bing|microsoft/i.test(query);
  return parseFeedItems(xml, limit + 4)
    .filter(item => aboutBing || !isBingBlockPage(item.url))
    .slice(0, limit)
    .map(item => ({ title: item.title, url: item.url, snippet: item.snippet, site: item.site }));
}

/** Google News for a query, which keeps working when the web results do not. */
async function newsFeed(query: string, limit: number): Promise<Page[]> {
  const xml = await fetchText(
    `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`,
    'application/rss+xml,text/xml',
  );
  return parseFeedItems(xml, limit).map(item => ({
    title: stripPublisher(item.title),
    url: item.url,
    snippet: item.snippet,
    site: item.site,
  }));
}

const STOP = new Set(['the', 'and', 'for', 'with', 'what', 'when', 'where', 'which', 'who', 'why', 'how',
  'last', 'this', 'that', 'from', 'about', 'does', 'did', 'was', 'were', 'are', 'is', 'news', 'latest',
  'tell', 'give', 'have', 'has', 'had', 'can', 'could', 'would', 'should', 'you', 'your', 'please', 'many', 'much']);

/** The words of the question that carry meaning, numbers included. */
export function queryWords(query: string): string[] {
  const raw = query.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
  const words: string[] = [];
  for (const word of raw) {
    if (STOP.has(word)) continue;
    let stem = word;
    if (/^[a-z]+$/.test(word) && word.length > 4) {
      stem = word.replace(/ies$/, 'y').replace(/(ing|ed|es|s)$/, '');
      if (stem.length < 3) stem = word;
    }
    if (!words.includes(stem)) words.push(stem);
  }
  return words;
}

const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ');

/** True when a page speaks about the question, not something else. */
function relevant(query: string, page: Page): boolean {
  const words = queryWords(query);
  if (!words.length) return true;
  const text = `${page.title} ${page.snippet}`.toLowerCase();
  return words.some(word => text.includes(word));
}

/**
 * Web pages for a query: the result feed and the news feed together, with the
 * pages that do not speak about the question dropped. A cloud server gets poor
 * results from Bing, so the news feed carries recent questions.
 */
export async function webResults(query: string, limit: number): Promise<Page[]> {
  return cached(`web:${limit}:${query.toLowerCase()}`, async () => {
    const [web, news] = await Promise.all([
      bingFeed(query, limit).catch(() => [] as Page[]),
      newsFeed(query, limit).catch(() => [] as Page[]),
    ]);
    const pages: Page[] = [];
    const seen = new Set<string>();
    for (const page of [...web, ...news]) {
      if (seen.has(page.url) || !relevant(query, page)) continue;
      seen.add(page.url);
      pages.push(page);
      if (pages.length >= limit) break;
    }
    // Nothing matched: keep what the web had rather than answer with nothing.
    return pages.length ? pages : web.slice(0, limit);
  });
}

/** Turn HTML into clean text. */
export function htmlToText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(nav|header|footer|form)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x?[0-9a-f]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Score one sentence against the question. Higher is better. */
export function scoreSentence(sentence: string, query: string, words: string[]): number {
  const text = norm(sentence);
  let score = 0;
  let covered = 0;
  for (const word of words) {
    if (text.includes(word)) {
      covered += 1;
      score += word.length >= 6 ? 3 : word.length >= 4 ? 2 : 1;
      if (/^[0-9]+$/.test(word)) score += 1;
    }
  }
  if (covered >= 2) score += 2;
  const q = query.toLowerCase();
  // "Who ..." is answered by a name or a winner; "when" by a date.
  if (/^\s*who\b/.test(q) && /\b(is|was|were|won|win|defeated|beat|signed|invented|wrote|founded|became)\b/.test(text)) score += 1;
  if (/^\s*when\b/.test(q) && /\b(1[0-9]{3}|20[0-9]{2})\b/.test(text)) score += 1;
  if (/\b(how many|how much|how old|how tall|how long)\b/.test(q) && /\d/.test(text)) score += 1;
  // Sentences with a real statement beat short captions and menu text.
  if (sentence.length >= 50 && sentence.length <= 300) score += 1;
  else if (sentence.length < 30) score -= 2;
  // Web page chrome and broken markup are never the answer.
  if (/-->|outdated browser|upgrade for free|javascript|cookie|subscribe|sign in|log in|advertisement|all rights reserved|read more|click above|watch this video|edit\s*\]|jump to content|retrieved\s+\d|from wikipedia, the free encyclopedia|coordinates:/.test(text)) score -= 6;
  if (/\[\s*\d+\s*\]/.test(sentence)) score -= 1;
  return score;
}

/** Split page text into sentences. */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“'])/)
    .map(s => s.replace(/\s+/g, ' ').replace(/\s*\[\s*\d+\s*\]/g, '').replace(/\s+([.,;:!?])/g, '$1').trim())
    .filter(s => s.length >= 30 && s.length <= 400);
}

/** The best sentences of one page that speak about the question. */
export function bestSentences(html: string, query: string, max = 3): string[] {
  const words = queryWords(query);
  if (!words.length) return [];
  const text = htmlToText(html);
  const scored = sentences(text)
    .map(sentence => ({ sentence, score: scoreSentence(sentence, query, words) }))
    .filter(item => item.score >= Math.max(2, Math.min(3, words.length)))
    .sort((a, b) => b.score - a.score);
  const picked: string[] = [];
  for (const item of scored) {
    if (picked.length >= max) break;
    if (picked.includes(item.sentence)) continue;
    picked.push(item.sentence);
  }
  return picked;
}

/** Read one page and pull out its best sentences. */
async function readResultPage(page: Page, query: string): Promise<string[]> {
  if (!/^https?:\/\//i.test(page.url)) return [];
  if (/news\.google\.com/i.test(page.url)) return [];
  if (/wikipedia\.org/i.test(page.url)) return [];
  if (/\.(pdf|jpg|jpeg|png|gif|webp|zip|mp4|mp3)(\?|$)/i.test(page.url)) return [];
  try {
    const html = await fetchText(page.url, 'text/html', PAGE_TIMEOUT_MS);
    return bestSentences(html, query, 3);
  } catch {
    return [];
  }
}

/** A short Wikipedia summary for the question, or an empty string. */
export async function wikiAnswer(query: string): Promise<string> {
  return cached(`wiki:${query.toLowerCase()}`, async () => {
    const words = queryWords(query);
    if (!words.length) return '';
    const search = await fetchText(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=5`,
      'application/json',
    );
    let titles: string[] = [];
    try {
      titles = (JSON.parse(search)?.query?.search ?? []).map((item: any) => String(item?.title ?? '')).filter(Boolean);
    } catch {
      return '';
    }
    if (!titles.length) return '';
    // Read the lead of the top results and keep the article that speaks about
    // the question best, not just the one whose title shares a word.
    const url =
      'https://en.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&exlimit=max&redirects=1&format=json&titles=' +
      encodeURIComponent(titles.join('|'));
    let extracts: Array<{ title: string; extract: string }> = [];
    try {
      const data = JSON.parse(await fetchText(url, 'application/json'));
      const pages = data?.query?.pages ?? {};
      extracts = Object.values(pages)
        .map((page: any) => ({ title: String(page?.title ?? ''), extract: typeof page?.extract === 'string' ? page.extract.trim() : '' }))
        .filter((page: { title: string; extract: string }) => page.title && page.extract);
    } catch {
      return '';
    }
    let bestTitle = '';
    let bestExtract = '';
    let bestScore = 0;
    for (const page of extracts) {
      const hay = (page.title + ' ' + page.extract.slice(0, 1400)).toLowerCase();
      let score = 0;
      for (const word of words) if (hay.includes(word)) score += word.length >= 6 ? 3 : word.length >= 4 ? 2 : 1;
      if (page.title.toLowerCase().split(/\s+/).some(part => words.includes(part.toLowerCase()))) score += 1;
      if (score > bestScore) {
        bestScore = score;
        bestTitle = page.title;
        bestExtract = page.extract;
      }
    }
    if (!bestExtract) return '';
    const scored = sentences(bestExtract)
      .map(sentence => ({ sentence, score: scoreSentence(sentence, query, words) }))
      .sort((a, b) => b.score - a.score);
    const top = scored[0];
    if (top && top.score >= 4) {
      return scored.filter(item => item.score >= top.score - 1).slice(0, 2).map(item => item.sentence).join(' ');
    }
    // The lead's first sentence is usually the definition; use it when
    // nothing scored well.
    const lead = sentences(bestExtract)[0] ?? bestExtract.slice(0, 300);
    return bestTitle ? lead.slice(0, 600) : '';
  });
}

/** The full answer for a question: text plus every page it came from. */
export async function search(query: string, limit = 8): Promise<SearchAnswer> {
  const clean = query.trim().slice(0, 400);
  if (!clean) return { query: '', answer: '', sources: [], parts: [] };

  const [pages, wiki] = await Promise.all([
    webResults(clean, limit).catch(() => [] as Page[]),
    wikiAnswer(clean).catch(() => ''),
  ]);

  // Read the top pages for real text, a few at a time.
  const top = pages.slice(0, 4);
  const read = await Promise.all(top.map(page => readResultPage(page, clean).catch(() => [] as string[])));

  const parts: SearchPart[] = [];
  const seenText = new Set<string>();
  const addPart = (text: string, url: string, score: number) => {
    const key = norm(text).slice(0, 80);
    if (!text || seenText.has(key)) return;
    seenText.add(key);
    parts.push({ text: text.trim(), url, score: Number(score.toFixed(3)) });
  };

  if (wiki) {
    const wikiPage = pages.find(p => /wikipedia\.org/i.test(p.url));
    addPart(wiki, wikiPage?.url ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(clean)}`, 1);
  }
  read.forEach((lines, index) => {
    const source = top[index];
    if (!source) return;
    lines.forEach(line => addPart(line, source.url, 0.9 - index * 0.1));
  });
  pages.forEach((page, index) => {
    addPart(page.snippet || page.title, page.url, (pages.length - index) / (pages.length + 1));
  });
  parts.sort((a, b) => b.score - a.score);

  const sources: Page[] = [];
  const seenUrl = new Set<string>();
  for (const page of pages) {
    if (seenUrl.has(page.url)) continue;
    seenUrl.add(page.url);
    sources.push(page);
  }

  // Prefer text read from a page over snippets, which are often just titles.
  const readText = parts.filter(part => part.url && !/wikipedia\.org/i.test(part.url)).slice(0, 2).map(part => part.text).join(' ');
  const answer = wiki || readText.slice(0, 800) || pages.slice(0, 3).map(page => page.snippet).filter(Boolean).join(' ').slice(0, 700);

  return { query: clean, answer, sources, parts: parts.slice(0, 12) };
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
