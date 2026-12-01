/* ------------------------------------------------------------------
   closet · tools/enrich/lib/video.mjs
   What a YouTube video is about, without an API key.

     oEmbed      youtube.com/oembed: the video's title and channel.
                 Public, stable, and a 401/404 means the video is
                 private or gone.
     watch page  the description, keywords and category, read from
                 the player data embedded in the page. Not an API, so
                 it may break; when it does, oEmbed alone still counts.
   ------------------------------------------------------------------ */

import { clean, fetchWithLimit } from './util.mjs';

export async function readYouTube(id) {
  const out = { ok: false, dead: false, unreachable: false, title: '', channel: '',
    description: '', keywords: [], category: '' };
  const watch = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;

  let res, buffer;
  try {
    ({ res, buffer } = await fetchWithLimit(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`));
  } catch (err) {
    out.unreachable = true;
    out.error = err.name === 'AbortError' ? 'timed out' : err.message;
    return out;
  }
  /* 401: private or embedding disabled. 404: removed. Either way the
     video can no longer be watched from here. */
  if (res.status === 401 || res.status === 403 || res.status === 404) {
    out.dead = res.status === 404;
    out.status = res.status;
    return out;
  }
  if (!res.ok) return out;

  try {
    /* fetchWithLimit has already read the body into `buffer`. */
    const o = JSON.parse(buffer.toString('utf8'));
    out.title = clean(o.title);
    out.channel = clean(o.author_name);
    out.ok = true;
  } catch {
    return out;
  }

  try {
    const { res: page, buffer } = await fetchWithLimit(watch);
    if (page.ok && buffer) {
      const html = buffer.toString('utf8');
      const str = (key) => {
        const m = html.match(new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`));
        if (!m) return '';
        try { return JSON.parse(`"${m[1]}"`); } catch { return ''; }
      };
      out.description = cleanDescription(str('shortDescription'));
      out.category = str('category');
      const kw = html.match(/"keywords":(\[(?:"(?:[^"\\]|\\.)*",?)*\])/);
      if (kw) {
        try { out.keywords = JSON.parse(kw[1]).map((k) => clean(k).toLowerCase()).filter(Boolean).slice(0, 12); } catch {}
      }
    }
  } catch {
    /* The extras are a bonus; oEmbed already gave the essentials. */
  }
  return out;
}

/* Descriptions are mostly links, sponsor reads and hashtags. Keep the
   prose at the top. */
function cleanDescription(text) {
  const lines = String(text || '').split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/https?:\/\//.test(l) && !/^#\w/.test(l));
  return clean(lines.join(' '), 400);
}
