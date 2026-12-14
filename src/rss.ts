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

/** Every item of a feed, as title, link, plain description and the publisher. */
export function parseFeedItems(xml: string, limit = 10): Array<Source & { site: string }> {
  const items = xml.match(/<item>([\s\S]*?)<\/item>/gi) || [];
  const out: Array<Source & { site: string }> = [];
  for (const block of items) {
    const title = plainText(tag(block, 'title'));
    const url = tag(block, 'link');
    if (!title || !/^https?:\/\//.test(url)) continue;
    const description = plainText(tag(block, 'description')).slice(0, 400);
    // Google News links are redirects; the real publisher is in <source url="...">.
    const publisher = block.match(/<source[^>]*\surl="([^"]+)"/i);
    const site = publisher ? siteOf(publisher[1]!) : siteOf(url);
    out.push({ title, url, snippet: description, site });
    if (out.length >= limit) break;
  }
  return out;
}

/** Google News puts the publisher name at the end of each title. */
export const stripPublisher = (title: string): string => title.replace(/\s+-\s+[^-]{2,40}$/, '').trim();

/** True for the generic Microsoft pages that Bing serves to a blocked client. */
export const isBingBlockPage = (url: string): boolean =>
  /msockid/i.test(url) || /(^|\.)(microsoft|bing|microsoftonline|live|office)\.(com|net)$/i.test(siteOf(url));
