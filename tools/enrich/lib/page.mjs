/* ------------------------------------------------------------------
   closet · tools/enrich/lib/page.mjs
   Fetch a url and read it: metadata, kind (from JSON-LD, og:type
   and a few domain rules) and the article text via Readability.
   Lives in CI because a static page cannot fetch other origins.
   ------------------------------------------------------------------ */

import { createRequire } from 'node:module';
import { join } from 'node:path';
import { optional, hostOf, absolute, clean, countWords, fetchWithLimit, CODE_ROOT } from './util.mjs';

const Local = createRequire(import.meta.url)(join(CODE_ROOT, 'lib', 'enrich-local.js'));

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
  /* Site rules first (shared with capture, lib/enrich-local.js). */
  const byDomain = Local.kindFromDomain(url);
  if (byDomain) return byDomain;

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
  if (/^video/.test(ogType)) return 'video';
  if (/^music/.test(ogType)) return 'audio';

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

/* ---------------- the article, as markdown ----------------
   Readability's cleaned HTML, flattened to the little markdown the
   reader understands: headings, paragraphs, lists, quotes, and
   `![alt](url)` on a line of its own where a picture stood. Pictures
   keep their reading order; `images` lists their urls once each. */

const BLOCKS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE', 'FIGURE', 'IMG', 'PICTURE', 'TABLE']);

/* The biggest real picture an <img> offers: srcset beats src, and lazy
   loaders hide the real url in data-* while src is a placeholder. */
export function imageUrl(img, base) {
  const sets = [img.getAttribute('srcset'), img.getAttribute('data-srcset')]
    .concat(Array.from((img.closest('picture') || { querySelectorAll: () => [] }).querySelectorAll('source'))
      .map((s) => s.getAttribute('srcset') || s.getAttribute('data-srcset')))
    .filter(Boolean);
  let best = null, bestW = 0;
  for (const set of sets) {
    for (const part of set.split(/,\s+(?=\S)/)) {
      const [u, size] = part.trim().split(/\s+/);
      const w = size && /w$/.test(size) ? parseInt(size, 10) : size && /x$/.test(size) ? parseFloat(size) * 1000 : 1;
      if (u && w >= bestW) { best = u; bestW = w; }
    }
  }
  const raw = best || img.getAttribute('data-src') || img.getAttribute('data-original') ||
    img.getAttribute('data-lazy-src') || img.getAttribute('src') || '';
  if (!raw || /^data:/.test(raw)) return '';
  const abs = absolute(base, raw);
  return /^https?:/.test(abs) ? abs : '';
}

/* A 1x1 tracker, a spacer, an avatar-sized icon: not worth keeping. */
function tooSmall(img) {
  const w = parseInt(img.getAttribute('width') || '0', 10);
  const h = parseInt(img.getAttribute('height') || '0', 10);
  return (w && w < 80) || (h && h < 80);
}

function inline(node) {
  return clean(node.textContent || '').replace(/\s+/g, ' ');
}

export function articleMarkdown(doc, base) {
  const lines = [];
  const images = [];
  const push = (line) => { if (line) lines.push(line, ''); };

  const picture = (img, caption) => {
    if (tooSmall(img)) return;
    const u = imageUrl(img, base);
    if (!u) return;
    if (!images.includes(u)) images.push(u);
    /* Its own alt only: the caption follows as text already. */
    const alt = clean(img.getAttribute('alt') || '', 200).replace(/[\[\]]/g, '');
    push(`![${alt}](${u})`);
    if (caption) push(`> ${caption}`);
  };

  const walk = (node) => {
    for (const el of Array.from(node.children)) {
      const tag = el.tagName;
      if (tag === 'IMG') { picture(el, ''); continue; }
      if (tag === 'FIGURE' || tag === 'PICTURE') {
        const cap = el.querySelector('figcaption');
        const caption = cap ? inline(cap) : '';
        const imgs = el.querySelectorAll('img');
        if (imgs.length) imgs.forEach((img, i) => picture(img, i === imgs.length - 1 ? caption : ''));
        else if (caption) push(caption);
        continue;
      }
      if (/^H[1-6]$/.test(tag)) { push('#'.repeat(Math.min(4, Number(tag[1]) + 1)) + ' ' + inline(el)); continue; }
      if (tag === 'LI') {
        lines.push((el.parentElement && el.parentElement.tagName === 'OL' ? '1. ' : '- ') + inline(el));
        el.querySelectorAll('img').forEach((img) => picture(img, ''));
        continue;
      }
      if (tag === 'BLOCKQUOTE') { push('> ' + inline(el)); continue; }
      if (tag === 'PRE' || tag === 'TABLE') { push(inline(el)); continue; }
      if (tag === 'P') {
        /* A paragraph that holds a picture: the text, then the picture. */
        const imgs = el.querySelectorAll('img');
        imgs.forEach((img) => img.remove());
        push(inline(el));
        imgs.forEach((img) => picture(img, ''));
        continue;
      }
      /* A wrapper (div, section, ul, ol…): its blocks, or its text. */
      if (Array.from(el.querySelectorAll('*')).some((c) => BLOCKS.has(c.tagName))) {
        walk(el);
        if (tag === 'UL' || tag === 'OL') lines.push('');
      } else {
        push(inline(el));
      }
    }
  };

  walk(doc.body);
  return { text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), images };
}

/* ---------------- the card's picture ---------------- */

/* Names sites give the one share image they use for every page. */
const GENERIC_NAME = /\/(og|og-image|ogimage|og-default|social|social-card|share|default|logo|icon|placeholder)\.(png|jpe?g|webp|gif|svg)$/i;

/* The og:image a site's homepage declares: if a page offers the same
   one, it is the site's picture, not the page's. Once per origin. */
const siteImages = new Map();
function siteImage(origin) {
  if (!siteImages.has(origin)) {
    siteImages.set(origin, fetchWithLimit(origin + '/').then(({ res, buffer }) => {
      if (!res.ok || !buffer) return '';
      const html = buffer.toString('utf8');
      const m = html.match(/<meta[^>]+(?:property|name)=["'](?:og|twitter):image["'][^>]*content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["'](?:og|twitter):image["']/i);
      return m ? absolute(origin + '/', m[1].replace(/&amp;/g, '&')) : '';
    }).catch(() => ''));
  }
  return siteImages.get(origin);
}

export async function isGenericImage(image, pageUrl) {
  if (!image) return true;
  let page, img;
  try { page = new URL(pageUrl); img = new URL(image); } catch { return true; }
  if (GENERIC_NAME.test(img.pathname)) return true;
  if (page.pathname === '/' || page.pathname === '') return false;   /* the homepage's own */
  const site = await siteImage(page.origin);
  return !!site && site.split('#')[0] === image.split('#')[0];
}

export async function chooseHero(ogImage, articleImages, pageUrl) {
  if (ogImage && !(await isGenericImage(ogImage, pageUrl))) return { url: ogImage, from: 'og' };
  for (const u of articleImages) {
    if (!(await isGenericImage(u, pageUrl))) return { url: u, from: 'article' };
  }
  return { url: '', from: '' };
}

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
  const ogImage = absolute(out.canonical, meta(doc, 'og:image') || meta(doc, 'twitter:image'));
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
        /* The same article with its pictures in place, for the archive. */
        if (article.content) {
          const md = articleMarkdown(new jsdom.JSDOM(article.content, { url: out.canonical }).window.document, out.canonical);
          out.markdown = md.text;
          out.images = md.images;
        }
      }
    } catch (err) {
      console.warn('  ~ readability failed:', err.message);
    }
  }

  /* The card's picture: the page's own og:image if it is really this
     page's, else the article's first picture, else none. Better no
     picture than the site's logo on every card. */
  const hero = await chooseHero(ogImage, out.images || [], out.canonical);
  out.hero = hero.url;
  out.heroFrom = hero.from;

  /* A page with real prose in it is an article whatever it claimed. */
  if (!out.kind) out.kind = out.words > 400 ? 'article' : 'link';

  out.ok = true;
  return out;
}
