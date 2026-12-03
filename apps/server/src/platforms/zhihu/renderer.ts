import type { DocumentNode } from '@tattoo/contracts';
import { inspectDocument } from '../../content/document';
import type { ZhihuImage } from './provider';

export const ZHIHU_RENDER_VERSION = 'zhihu-article-v1';
const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escape = (value: string) => value.replace(/[&<>"']/g, (c) => entities[c]!);
const tags: Record<string, string> = {
  bold: 'b',
  italic: 'i',
  strike: 's',
  underline: 'u',
  code: 'code',
};

export function zhihuProblems(title: string, document: DocumentNode) {
  const { text } = inspectDocument(document);
  const problems: string[] = [];
  if (!title.trim() || /[\r\n]/.test(title) || [...title].length > 100)
    problems.push('知乎文章标题须为单行非空文字，最多 100 字。');
  const length = [...text.trim()].length;
  if (length < 9 || length > 100000) problems.push('知乎文章正文须包含 9 至 100000 字的文字。');
  function longCaption(node: DocumentNode): boolean {
    return (
      (node.type === 'image' && [...String(node.attrs?.alt ?? '')].length > 140) ||
      Boolean(node.content?.some(longCaption))
    );
  }
  if (longCaption(document)) problems.push('知乎图片说明最多 140 字，请缩短正文图片说明。');
  return problems;
}

// Preview resolves saved images locally. Publication uses the metadata from Zhihu's upload receipt.
export function renderZhihuArticle(
  document: DocumentNode,
  images?: ReadonlyMap<string, ZhihuImage>,
): string {
  inspectDocument(document);
  function render(node: DocumentNode): string {
    const children = () => (node.content ?? []).map(render).join('');
    const wrap = (tag: string) => `<${tag}>${children()}</${tag}>`;
    switch (node.type) {
      case 'doc':
        return children();
      case 'text': {
        let result = escape(node.text!);
        for (const mark of node.marks ?? []) {
          if (mark.type === 'link')
            result = `<a href="${escape(String(mark.attrs!.href))}">${result}</a>`;
          else result = `<${tags[mark.type]}>${result}</${tags[mark.type]}>`;
        }
        return result;
      }
      case 'paragraph':
        return `<p>${children() || '<br>'}</p>`;
      case 'heading':
        return wrap(`h${node.attrs!.level}`);
      case 'hardBreak':
        return '<br>';
      case 'horizontalRule':
        return '<hr />';
      case 'blockquote': {
        const paragraphs = (node.content ?? []).map((child) =>
          child.type === 'paragraph' ? (child.content ?? []).map(render).join('') : render(child),
        );
        return `<blockquote>${paragraphs.join('<br>')}</blockquote>`;
      }
      case 'orderedList': {
        const start = Number(node.attrs?.start ?? 1);
        return `<ol${start === 1 ? '' : ` start="${start}"`}>${children()}</ol>`;
      }
      case 'bulletList':
        return wrap('ul');
      case 'listItem':
        return wrap('li');
      case 'codeBlock':
        return `<pre lang="${escape(String(node.attrs?.language ?? ''))}">${children()}</pre>`;
      case 'image': {
        const id = String(node.attrs!.assetId);
        const caption = escape(String(node.attrs?.alt ?? ''));
        if (!images)
          return `<img src="/api/v1/assets/${encodeURIComponent(id)}" alt="${caption}" />`;
        const image = images.get(id);
        if (!image) throw new Error('知乎配图尚未完成上传');
        const attrs = [
          `src="${escape(image.url)}"`,
          `data-caption="${caption}"`,
          `data-size="${image.width >= 343 ? 'normal' : 'small'}"`,
          `data-rawwidth="${image.width}"`,
          `data-rawheight="${image.height}"`,
          `data-watermark="${image.watermark}"`,
          `data-original-src="${escape(image.originalUrl)}"`,
          `data-watermark-src="${escape(image.watermarkUrl)}"`,
          'data-private-watermark-src=""',
        ];
        return `<img ${attrs.join(' ')} />`;
      }
      default:
        throw new Error('知乎正文格式不支持');
    }
  }
  return render(document);
}
