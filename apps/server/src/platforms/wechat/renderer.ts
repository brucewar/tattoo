import { safeHttpUrl, type DocumentNode } from '@tattoo/contracts';
import { ContentError, inspectDocument } from '../../content/document';
import { isWechatImageUrl } from './image-url';

export const RENDER_VERSION = 'wechat-editorial-v3';

const textColor = '#35363c';
const palettes = [
  {
    heading: '#963a2c',
    subheading: '#6f4c2d',
    emphasis: '#a53f2c',
    quote: '#684334',
    tint: '#faf0eb',
    rule: '#e7cdc0',
  },
  {
    heading: '#18587c',
    subheading: '#3b4d78',
    emphasis: '#1a6583',
    quote: '#344e63',
    tint: '#eef5f9',
    rule: '#c9dde9',
  },
  {
    heading: '#663f86',
    subheading: '#554474',
    emphasis: '#8a405e',
    quote: '#544261',
    tint: '#f6eff8',
    rule: '#e0cde6',
  },
] as const;

// The title is part of the saved revision used by both preview and delivery.
function paletteForTitle(title: string) {
  let hash = 0;
  for (const character of title.trim().normalize('NFC'))
    hash = (Math.imul(hash, 31) + character.codePointAt(0)!) >>> 0;
  return palettes[hash % palettes.length]!;
}

const escape = (v: string) =>
  v.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
export function renderDocument(
  doc: DocumentNode,
  imageUrls: Record<string, string> = {},
  title = '',
): string {
  inspectDocument(doc);
  const palette = paletteForTitle(title);
  function render(n: DocumentNode, color: string = textColor): string {
    const children = (childColor = color) =>
      (n.content ?? []).map((child) => render(child, childColor)).join('');
    switch (n.type) {
      case 'doc':
        return `<section style="font-size:16px;line-height:1.85;color:${color};word-break:break-word;">${children()}</section>`;
      case 'text': {
        let value = escape(n.text ?? '');
        for (const mark of n.marks ?? []) {
          if (mark.type === 'bold')
            value = `<strong style="color:${color === textColor ? palette.emphasis : color};">${value}</strong>`;
          if (mark.type === 'italic') value = `<em>${value}</em>`;
          if (mark.type === 'strike') value = `<s>${value}</s>`;
          if (mark.type === 'underline') value = `<u>${value}</u>`;
          if (mark.type === 'code')
            value = `<code style="background:${palette.tint};padding:2px 5px;font-family:monospace;">${value}</code>`;
          if (mark.type === 'link') {
            const href = String(mark.attrs?.href ?? '');
            value += ` <span style="font-size:12px;color:#63656d;">[${escape(href)}]</span>`;
          }
        }
        return value;
      }
      case 'paragraph':
        return `<p style="margin:0 0 16px;color:${color};">${children() || '<br>'}</p>`;
      case 'heading': {
        const level = Number(n.attrs?.level);
        if (level === 2)
          return `<h2 style="font-size:22px;line-height:1.45;margin:32px 0 14px;padding-left:12px;border-left:4px solid ${palette.heading};font-weight:700;color:${palette.heading};">${children(palette.heading)}</h2>`;
        return `<h3 style="font-size:18px;line-height:1.5;margin:22px 0 10px;font-weight:700;color:${palette.subheading};">${children(palette.subheading)}</h3>`;
      }
      case 'bulletList':
        return `<ul style="margin:0 0 18px;padding-left:24px;color:${color};">${children()}</ul>`;
      case 'orderedList':
        return `<ol start="${n.attrs?.start ?? 1}" style="margin:0 0 18px;padding-left:24px;color:${color};">${children()}</ol>`;
      case 'listItem':
        return `<li style="margin-bottom:8px;">${children()}</li>`;
      case 'blockquote':
        return `<blockquote style="border-left:3px solid ${palette.heading};padding:14px 16px 2px;margin:24px 0;background-color:${palette.tint};color:${palette.quote};">${children(palette.quote)}</blockquote>`;
      case 'codeBlock':
        return `<pre style="white-space:pre-wrap;word-break:break-all;padding:18px;background-color:${palette.tint};border-radius:6px;font-size:13px;line-height:1.7;"><code>${children()}</code></pre>`;
      case 'hardBreak':
        return '<br>';
      case 'horizontalRule':
        return `<hr style="border:0;border-top:1px solid ${palette.rule};margin:28px 0;">`;
      case 'image': {
        const url = imageUrls[String(n.attrs?.assetId)] ?? `/api/v1/assets/${n.attrs?.assetId}`;
        if (
          !(url.startsWith('https://') && safeHttpUrl.safeParse(url).success) &&
          !isWechatImageUrl(url) &&
          !/^\/api\/v1\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            url,
          )
        )
          throw new ContentError('图片地址无效');
        return `<img src="${escape(url)}" alt="${escape(String(n.attrs?.alt ?? ''))}" style="display:block;max-width:100%;height:auto;margin:20px auto;">`;
      }
      default:
        throw new ContentError('正文格式不支持');
    }
  }
  return render(doc);
}
// Numeric rules are centralized in limits.ts; optional explicit limits support boundary tests.
export type WechatLimits = {
  titleCharacters: number;
  digestCharacters: number;
  authorCharacters: number;
  htmlCharacters: number;
  htmlBytes: number;
  sourceUrlBytes?: number;
};
export function validateWechat(
  input: {
    title: string;
    digest: string;
    author: string;
    coverId: string | null;
    document: DocumentNode;
    sourceUrl?: string;
  },
  limits: WechatLimits,
  finalHtml?: string,
) {
  const problems: string[] = [];
  if (!input.title.trim()) problems.push('请填写标题');
  if (input.title.length > limits.titleCharacters) problems.push('标题超出公众号限制');
  if (input.digest.length > limits.digestCharacters) problems.push('摘要超出公众号限制');
  if (input.author.length > limits.authorCharacters) problems.push('作者超出公众号限制');
  if (
    limits.sourceUrlBytes !== undefined &&
    Buffer.byteLength(input.sourceUrl ?? '', 'utf8') > limits.sourceUrlBytes
  )
    problems.push('原文链接超出公众号限制');
  if (!input.coverId) problems.push('请上传文章封面');
  const info = inspectDocument(input.document);
  if (!info.text.trim() && !info.assetIds.length) problems.push('正文不能为空');
  const html = finalHtml ?? renderDocument(input.document, undefined, input.title);
  if (html.length >= limits.htmlCharacters || Buffer.byteLength(html, 'utf8') >= limits.htmlBytes)
    problems.push('排版后的正文超出公众号限制');
  return problems;
}
