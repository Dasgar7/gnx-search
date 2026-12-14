/**
 * HTML and JSON parsers for the engines behind GNX Search.
 *
 * Each parser is pure, so the tests can run it against saved markup without
 * touching the network.
 */

export type Source = { title: string; url: string; snippet: string };

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#x27': "'",
};

/** Decode the few HTML entities that appear in results. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#?[a-zA-Z0-9]+);/g, (whole, name: string) => {
    const key = name.toLowerCase();
    if (ENTITIES[key] !== undefined) return ENTITIES[key]!;
    if (key.startsWith('#x')) {
      const code = Number.parseInt(key.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (key.startsWith('#')) {
      const code = Number.parseInt(key.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return whole;
  });
}

/** Drop tags, decode entities and squeeze whitespace. */
export function plainText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** A readable site name from a URL, for the app's source bubbles. */
export function siteOf(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    return host;
  } catch {
    return '';
  }
}

/** Bing wraps result links in a redirect; the real page is in the `u` parameter. */
function unwrapBingUrl(href: string): string {
  const clean = decodeEntities(href);
  try {
    const url = new URL(clean, 'https://www.bing.com');
    const wrapped = url.searchParams.get('u');
    if (wrapped) {
      if (/^https?:\/\//.test(wrapped)) return wrapped;
      // Bing sends the target as "a1" plus base64url text.
      const body = wrapped.startsWith('a1') ? wrapped.slice(2) : wrapped;
      try {
        const decoded = Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        if (/^https?:\/\//.test(decoded)) return decoded;
      } catch {
        // Fall through to the plain link.
      }
    }
    if (/^https?:\/\//.test(clean) && !url.hostname.endsWith('bing.com')) return url.toString();
    return '';
  } catch {
    return '';
  }
}

/** The organic results on a Bing result page, in order, without duplicates. */
export function parseBingResults(html: string, limit = 10): Source[] {
  const chunks = html.split(/<li class="b_algo"/).slice(1);
  const out: Source[] = [];
  const seen = new Set<string>();
  for (const chunk of chunks) {
    const link = chunk.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!link) continue;
    const url = unwrapBingUrl(link[1]!);
    if (!url || seen.has(url)) continue;
    const title = plainText(link[2]!);
    if (!title) continue;
    const snippetMatch =
      chunk.match(/<p class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i) ||
      chunk.match(/<p[^>]*>([\s\S]*?)<\/p>/i) ||
      chunk.match(/<div class="b_caption"[^>]*>([\s\S]*?)<\/div>/i);
    const snippet = snippetMatch ? plainText(snippetMatch[1]!).slice(0, 400) : '';
    seen.add(url);
    out.push({ title, url, snippet });
    if (out.length >= limit) break;
  }
  return out;
}

/** Images from a Bing image page. Each tile carries its data in `m="..."`. */
export function parseBingImages(html: string, limit = 10): Array<{
  title: string; image: string; thumbnail: string; page: string; site: string;
}> {
  const tiles = html.match(/<a class="iusc"[^>]*?\sm="([^"]+)"/g) || [];
  const out: Array<{ title: string; image: string; thumbnail: string; page: string; site: string }> = [];
  for (const tile of tiles) {
    const raw = tile.match(/\sm="([^"]+)"/);
    if (!raw) continue;
    let data: any;
    try {
      data = JSON.parse(decodeEntities(raw[1]!));
    } catch {
      continue;
    }
    const image = typeof data.murl === 'string' ? data.murl : '';
    if (!image) continue;
    out.push({
      title: typeof data.t === 'string' ? data.t : '',
      image,
      thumbnail: typeof data.turl === 'string' ? data.turl : image,
      page: typeof data.purl === 'string' ? data.purl : '',
      site: siteOf(typeof data.purl === 'string' ? data.purl : image),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Videos from the YouTube results page. */
export function parseYouTubeVideos(html: string, limit = 10): Array<{
  title: string; url: string; thumbnail: string; channel: string;
}> {
  const out: Array<{ title: string; url: string; thumbnail: string; channel: string }> = [];
  const re = /"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{6,})"[\s\S]{0,2000}?"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/g;
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) && out.length < limit) {
    const id = match[1]!;
    if (seen.has(id)) continue;
    seen.add(id);
    let title = '';
    try { title = JSON.parse(`"${match[2]!}"`); } catch { title = match[2]!; }
    out.push({
      title,
      url: `https://www.youtube.com/watch?v=${id}`,
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      channel: '',
    });
  }
  return out;
}

/** Audio items from the Internet Archive. */
export function parseArchiveAudio(json: any, limit = 10): Array<{ title: string; url: string; creator: string }> {
  const docs = json?.response?.docs;
  if (!Array.isArray(docs)) return [];
  const out: Array<{ title: string; url: string; creator: string }> = [];
  for (const doc of docs) {
    const id = typeof doc?.identifier === 'string' ? doc.identifier : '';
    if (!id) continue;
    out.push({
      title: typeof doc?.title === 'string' ? doc.title : id,
      url: `https://archive.org/details/${encodeURIComponent(id)}`,
      creator: typeof doc?.creator === 'string' ? doc.creator : '',
    });
    if (out.length >= limit) break;
  }
  return out;
}
