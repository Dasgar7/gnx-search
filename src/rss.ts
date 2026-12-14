/**
 * RSS readers: Bing's result feed and Google News.
 *
 * Feeds are plain XML, so they stay readable from a cloud server where the
 * normal result page is blocked.
 */

import { decodeEntities, plainText, siteOf, type Source } from './parsers.js';

/** The value of one XML tag inside the item, with CDATA and entities removed. */
function tag(item: string, name: string): string {
  const match = item.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  if (!match) return '';
  const raw = match[1]!.replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '');
  return decodeEntities(raw).trim();
}

/** Every item of a feed, as title, link and plain description. */
export function parseFeedItems(xml: string, limit = 10): Array<Source & { site: string }> {
  const items = xml.match(/<item>([\s\S]*?)<\/item>/gi) || [];
  const out: Array<Source & { site: string }> = [];
  for (const block of items) {
    const title = plainText(tag(block, 'title'));
    const url = tag(block, 'link');
    if (!title || !/^https?:\/\//.test(url)) continue;
    const description = plainText(tag(block, 'description')).slice(0, 400);
    out.push({ title, url, snippet: description, site: siteOf(url) });
    if (out.length >= limit) break;
  }
  return out;
}

/** Google News puts the publisher name at the end of each title. */
export const stripPublisher = (title: string): string => title.replace(/\s+-\s+[^-]{2,40}$/, '').trim();

/** True for the generic Microsoft page that Bing serves to a blocked client. */
export const isBingBlockPage = (url: string): boolean =>
  /msockid/i.test(url) || /^https?:\/\/(www\.)?(microsoft|bing|account\.microsoft|m365\.cloud\.microsoft)\.com/i.test(url);
