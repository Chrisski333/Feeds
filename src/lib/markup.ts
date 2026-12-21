import { marked } from 'marked';
import { emojify, escapeHtml, htmlToText, sanitizeHtml } from './html';

marked.setOptions({ gfm: true, breaks: true });

/** Markdown (Lemmy, PieFed, PeerTube) → sanitised HTML */
export function markdownToHtml(md: string | undefined | null, baseUrl?: string): string {
  if (!md) return '';
  // Convert Lemmy spoilers ":::spoiler title … :::" into <details>
  const withSpoilers = md.replace(/^:::\s*spoiler\s+(.*)\n([\s\S]*?)\n:::\s*$/gm, (_m, title, body) => `<details><summary>${escapeHtml(title)}</summary>\n\n${body}\n\n</details>`);
  const html = marked.parse(withSpoilers, { async: false }) as string;
  return sanitizeHtml(html, { allowMedia: true, baseUrl });
}

export function markdownToText(md: string | undefined | null): string {
  return htmlToText(markdownToHtml(md));
}

export interface MfmResult {
  html: string;
  text: string;
  mentions: { url: string; id: string; acct: string }[];
  tags: { name: string; url: string }[];
}

/**
 * Misskey Flavored Markdown → HTML. Supports mentions, hashtags, links,
 * custom emojis, **bold**, *italic*, ~~strikethrough~~, `code`, code blocks,
 * quotes, <center>/<small> and removes effects such as $[shake …] (the content stays).
 */
export function mfmToHtml(src: string | null | undefined, opts: { host: string; emojis?: { shortcode: string; url: string }[] }): MfmResult {
  const mentions: MfmResult['mentions'] = [];
  const tags: MfmResult['tags'] = [];
  if (!src) return { html: '', text: '', mentions, tags };
  let text = src;
  // Resolve MFM functions $[name.args content] repeatedly (nested)
  for (let i = 0; i < 6 && /\$\[[\w.,=-]+ /.test(text); i++) text = text.replace(/\$\[[\w.,=-]+ ([^[\]]*?)\]/g, '$1');
  const blocks: string[] = [];
  // Protect code blocks
  text = text.replace(/```(?:\w+)?\n?([\s\S]*?)```/g, (_m, code) => {
    blocks.push(`<pre><code>${escapeHtml(code)}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  let html = escapeHtml(text);
  html = html
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*\*([\s\S]+?)\*\*\*/g, '<b><i>$1</i></b>')
    .replace(/\*\*([\s\S]+?)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<i>$2</i>')
    .replace(/~~([\s\S]+?)~~/g, '<del>$1</del>')
    .replace(/&lt;(\/?)(center|small|b|i|s|plain)&gt;/g, (_m, close, tag) => (tag === 'plain' || tag === 'center' ? '' : `<${close}${tag === 's' ? 'del' : tag}>`))
    .replace(/^&gt; ?(.*)$/gm, '<blockquote>$1</blockquote>');
  // Links: [text](URL) and bare URLs
  html = html.replace(/\??\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => `<a href="${url}">${label}</a>`);
  html = html.replace(/(^|[\s(>])(https?:\/\/[^\s<>"')]+)/g, (_m, pre, url) => `${pre}<a href="${url}">${url.replace(/^https?:\/\//, '')}</a>`);
  // Mentions @user or @user@host
  html = html.replace(/(^|[\s(>])@([\w.-]+)(?:@([\w.-]+\.[\w-]+))?/g, (_m, pre, user, host) => {
    const h = host ?? opts.host;
    const acct = host ? `${user}@${host}` : `${user}@${opts.host}`;
    const url = `https://${h}/@${user}`;
    mentions.push({ url, id: '', acct });
    return `${pre}<a href="${url}" class="mention">@${user}${host ? `@${host}` : ''}</a>`;
  });
  // Hashtags
  html = html.replace(/(^|[\s(>])#([\p{L}\p{N}_]+)/gu, (_m, pre, tag) => {
    const url = `https://${opts.host}/tags/${encodeURIComponent(tag)}`;
    tags.push({ name: tag, url });
    return `${pre}<a href="${url}" class="hashtag" rel="tag">#${tag}</a>`;
  });
  html = html.replace(/\u0000(\d+)\u0000/g, (_m, i) => blocks[Number(i)]);
  html = html.replace(/\n/g, '<br>');
  // Insert emojis only after sanitising (emojify only produces vetted <img> tags)
  return { html: emojify(sanitizeHtml(html), opts.emojis), text: src.replace(/\$\[[\w.,=-]+ ([^[\]]*?)\]/g, '$1'), mentions, tags };
}
