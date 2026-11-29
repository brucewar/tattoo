import { documentSchema, type DocumentNode, type Revision } from '@tattoo/contracts';

export type ExportPlatform = 'zhihu' | 'xiaohongshu' | 'juejin';
export type ExportAsset = { assetId: string; basename: string; role: 'cover' | 'body' };
export type PlatformExportPlan = {
  platform: ExportPlatform;
  title: string;
  textFileName: 'article.md' | 'note.txt';
  assets: ExportAsset[];
  renderText: (paths?: ReadonlyMap<string, string>) => string;
};

function collectAssets(coverId: string | null, document: DocumentNode): ExportAsset[] {
  const ordered = new Map<string, ExportAsset['role']>();
  if (coverId) ordered.set(coverId, 'cover');
  function visit(node: DocumentNode) {
    if (node.type === 'image') {
      const id = String(node.attrs?.assetId);
      if (!ordered.has(id)) ordered.set(id, 'body');
    }
    node.content?.forEach(visit);
  }
  visit(document);
  const digits = Math.max(2, String(ordered.size).length);
  return Array.from(ordered, ([assetId, role], i) => ({
    assetId,
    role,
    basename: `images/${String(i + 1).padStart(digits, '0')}-${role === 'cover' ? 'cover' : 'image'}`,
  }));
}

// User text must remain text even when a Markdown reader supports inline HTML.
function markdownText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([\\`*_\[\]~|#!])/g, '\\$1')
    .replace(
      /^([ \t]*)([-=]+|\+|\d{1,9}[.)])(?=\s|$)/gm,
      (_, space, marker: string) => space + marker.slice(0, -1) + '\\' + marker.slice(-1),
    );
}

function markdownUrl(url: string) {
  return url.replace(/[<>"\\&]/g, (c) => (c === '&' ? '&amp;' : encodeURIComponent(c)));
}

function ticks(text: string, minimum: number) {
  let length = minimum;
  for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  return '`'.repeat(length);
}

function renderInline(node: DocumentNode, markdown: boolean) {
  if (node.type === 'hardBreak') return markdown ? '  \n' : '\n';
  const text = node.text ?? '';
  const marks = node.marks ?? [];
  const href = marks.find((mark) => mark.type === 'link')?.attrs?.href;
  if (!markdown) return typeof href === 'string' && href !== text ? `${text}（${href}）` : text;

  let value = markdownText(text);
  if (marks.some((mark) => mark.type === 'code')) {
    const fence = ticks(text, 1);
    // Padding separates backticks in the literal text from the code delimiter.
    const padding = /^\s+$/.test(text) ? '' : ' ';
    value = fence + padding + text + padding + fence;
  }
  for (const mark of marks) {
    if (mark.type === 'bold') value = `**${value}**`;
    if (mark.type === 'italic') value = `*${value}*`;
    if (mark.type === 'strike') value = `~~${value}~~`;
    if (mark.type === 'underline') value = `<u>${value}</u>`;
  }
  return typeof href === 'string' ? `[${value}](<${markdownUrl(href)}>)` : value;
}

function renderDocument(
  doc: DocumentNode,
  markdown: boolean,
  image: (id: string, alt: string) => string,
) {
  function block(node: DocumentNode): string {
    const children = node.content ?? [];
    const blocks = () => children.map(block).filter(Boolean).join('\n\n');
    const inline = () => children.map((child) => renderInline(child, markdown)).join('');
    switch (node.type) {
      case 'doc':
      case 'listItem':
        return blocks();
      case 'paragraph':
        return inline();
      case 'heading':
        return markdown ? `${'#'.repeat(Number(node.attrs?.level))} ${inline()}` : inline();
      case 'horizontalRule':
        return markdown ? '---' : '——';
      case 'blockquote': {
        const quote = blocks();
        return markdown
          ? quote
              .split('\n')
              .map((line) => `> ${line}`)
              .join('\n')
          : quote;
      }
      case 'codeBlock': {
        const code = children.map((child) => child.text).join('');
        if (!markdown) return code;
        const fence = ticks(code, 3);
        const language = String(node.attrs?.language ?? '');
        const info = /^[\w#+.-]+$/.test(language) ? language : '';
        return `${fence}${info}\n${code}\n${fence}`;
      }
      case 'bulletList':
      case 'orderedList':
        return children
          .map((item, i) => {
            const marker =
              node.type === 'orderedList'
                ? `${Number(node.attrs?.start ?? 1) + i}. `
                : markdown
                  ? '- '
                  : '• ';
            const indent = ' '.repeat(marker.length);
            return marker + block(item).replace(/\n(?=.)/g, '\n' + indent);
          })
          .join('\n');
      case 'image': {
        if (!markdown) return '';
        const alt = markdownText(String(node.attrs?.alt ?? '').replace(/[\r\n]+/g, ' '));
        return image(String(node.attrs?.assetId), alt);
      }
      default:
        throw new Error('导出遇到无法识别的正文结构。');
    }
  }
  return block(doc);
}

export function planPlatformExport(
  revision: Revision,
  platform: ExportPlatform,
): PlatformExportPlan {
  const doc = documentSchema.parse(revision.document);
  const { title, author, digest, sourceUrl, coverId } = revision;
  const assets = collectAssets(coverId, doc);
  const imageNumbers = new Map(assets.map((asset, index) => [asset.assetId, index + 1]));
  const markdown = platform === 'zhihu' || platform === 'juejin';
  return {
    platform,
    title,
    textFileName: markdown ? 'article.md' : 'note.txt',
    assets,
    renderText(paths) {
      const heading = markdown ? `# ${markdownText(title.replace(/[\r\n]+/g, ' '))}` : title;
      const sections = [heading];
      if (markdown && author) sections.push(`作者：${markdownText(author)}`);
      if (markdown && digest) sections.push(`摘要：${markdownText(digest)}`);
      const body = renderDocument(doc, markdown, (assetId, alt) => {
        if (!paths) return `〔配图 ${imageNumbers.get(assetId)}${alt ? ' · ' + alt : ''}〕`;
        const path = paths.get(assetId);
        if (!path) throw new Error('导出包缺少正文图片路径。');
        return `![${alt}](${path})`;
      });
      if (body) sections.push(body);
      if (sourceUrl)
        sections.push(
          markdown ? `[原文链接](<${markdownUrl(sourceUrl)}>)` : `原文链接：${sourceUrl}`,
        );
      return sections.join('\n\n') + '\n';
    },
  };
}
