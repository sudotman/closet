/* ------------------------------------------------------------------
   closet · tools/enrich/lib/page.mjs
   Fetch a url and read it: metadata, kind (from JSON-LD, og:type
   and a few domain rules) and the article text via Readability.
   Lives in CI because a static page cannot fetch other origins.
   ------------------------------------------------------------------ */

import { optional, hostOf, absolute, clean, countWords, fetchWithLimit } from './util.mjs';

/* ---------------- classification ---------------- */

/* schema.org types we care about, mapped onto closet's kinds. */
const SCHEMA_KIND = {
  Product: 'product',
  Book: 'book',
  Recipe: 'recipe',
  Movie: 'movie',
  VideoObject: 'video',
  NewsArticle: 'article',
  Article: 'article',
  BlogPosting: 'article',
  TechArticle: 'article'
};

function kindFromStructured(doc, url) {
  const host = hostOf(url);

  /* Domain rules first: they are never wrong about themselves. */
  if (/(^|\.)youtube\.com$/.test(host) || host === 'youtu.be') return 'video';
  if (/(^|\.)vimeo\.com$/.test(host)) return 'video';
  if (host === 'github.com') {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    if (parts.length >= 2) return 'repo';
  }

  for (const node of doc.querySelectorAll('script[type="application/ld+json"]')) {
    let data;
    try { data = JSON.parse(node.textContent); } catch { continue; }
    const items = Array.isArray(data) ? data : [data, ...(data['@graph'] || [])];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const types = [].concat(item['@type'] || []);
      for (const t of types) if (SCHEMA_KIND[t]) return SCHEMA_KIND[t];
    }
  }

  const ogType = meta(doc, 'og:type');
  if (ogType === 'article') return 'article';
  if (ogType === 'product') return 'product';
  if (ogType === 'book') return 'book';
  if (ogType === 'video' || ogType === 'video.other') return 'video';

  return null;
}

function meta(doc, name) {
  const node =
    doc.querySelector(`meta[property="${name}"]`) ||
    doc.querySelector(`meta[name="${name}"]`);
  return node ? clean(node.getAttribute('content')) : '';
}

function price(doc) {
  const amount =
    meta(doc, 'product:price:amount') ||
    meta(doc, 'og:price:amount');
  const currency =
    meta(doc, 'product:price:currency') ||
    meta(doc, 'og:price:currency');
  if (!amount) return '';
  return currency ? `${currency} ${amount}` : amount;
}

/* ---------------- the read ---------------- */

export async function readPage(url) {
  const out = {
    ok: false, dead: false, unreachable: false, status: 0,
    title: '', site: hostOf(url), author: '', summary: '',
    hero: '', favicon: '', lang: '', kind: null,
    price: '', words: 0, text: '', canonical: url
  };

  let fetched;
  try {
    fetched = await fetchWithLimit(url);
  } catch (err) {
    /* Deliberately NOT `dead`. A DNS hiccup, a timeout, a runner
       with no egress — none of those are evidence that the page is
       gone, and marking a live link dead is the one mistake here
       that quietly corrupts the archive. Only a 404 or a 410 below
       counts, and an unreachable entry is simply retried next run. */
    out.unreachable = true;
    out.error = err.name === 'AbortError' ? 'timed out' : err.message;
    return out;
  }

  const { res, buffer, tooBig } = fetched;
  out.status = res.status;
  out.canonical = res.url || url;
  out.site = hostOf(out.canonical);

  if (res.status === 404 || res.status === 410) { out.dead = true; return out; }
  if (!res.ok || tooBig || !buffer) return out;

  const type = res.headers.get('content-type') || '';
  if (!/html|xml/.test(type)) {
    /* Not a page at all — a direct file. The caller decides. */
    out.contentType = type;
    out.ok = true;
    return out;
  }

  const jsdom = await optional('jsdom');
  if (!jsdom) return out;

  const dom = new jsdom.JSDOM(buffer.toString('utf8'), { url: out.canonical });
  const doc = dom.window.document;

  out.title =
    meta(doc, 'og:title') ||
    clean(doc.querySelector('title')?.textContent) ||
    clean(doc.querySelector('h1')?.textContent);

  out.summary = meta(doc, 'og:description') || meta(doc, 'description');
  out.author =
    meta(doc, 'article:author') ||
    meta(doc, 'author') ||
    clean(doc.querySelector('[rel="author"]')?.textContent);
  /* A url in the author slot is a link to a profile, not a name. */
  if (/^https?:/i.test(out.author)) out.author = '';

  out.lang = clean(doc.documentElement.getAttribute('lang') || '').slice(0, 8);
  out.hero = absolute(out.canonical, meta(doc, 'og:image') || meta(doc, 'twitter:image'));
  out.price = price(doc);
  out.kind = kindFromStructured(doc, out.canonical);

  const iconNode =
    doc.querySelector('link[rel="icon"]') ||
    doc.querySelector('link[rel="shortcut icon"]') ||
    doc.querySelector('link[rel="apple-touch-icon"]');
  out.favicon = iconNode
    ? absolute(out.canonical, iconNode.getAttribute('href'))
    : absolute(out.canonical, '/favicon.ico');

  /* ---- the article itself ---- */
  const readability = await optional('@mozilla/readability');
  if (readability) {
    try {
      /* Readability mutates the document, so give it a clone and
         keep the original for anything read afterwards. */
      const clone = new jsdom.JSDOM(buffer.toString('utf8'), { url: out.canonical });
      const article = new readability.Readability(clone.window.document).parse();
      if (article && article.textContent) {
        out.text = article.textContent.replace(/\n{3,}/g, '\n\n').trim();
        out.words = countWords(out.text);
        if (!out.title && article.title) out.title = clean(article.title);
        if (!out.author && article.byline) out.author = clean(article.byline);
        if (!out.summary && article.excerpt) out.summary = clean(article.excerpt, 400);
      }
    } catch (err) {
      console.warn('  ~ readability failed:', err.message);
    }
  }

  /* A page with real prose in it is an article whatever it claimed. */
  if (!out.kind) out.kind = out.words > 400 ? 'article' : 'link';

  out.ok = true;
  return out;
}
