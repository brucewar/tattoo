import type { DocumentNode } from '@tattoo/contracts';

export const COVER_ONLY = 'COVER_ONLY';
export const WITH_ILLUSTRATIONS = 'WITH_ILLUSTRATIONS';

function blockText(node: DocumentNode): string {
  if (node.type === 'hardBreak') return '\n';
  const separator = ['paragraph', 'heading', 'codeBlock'].includes(node.type) ? '' : '\n';
  return node.text ?? node.content?.map(blockText).join(separator) ?? '';
}

export function planTopicIllustrations(document: DocumentNode) {
  let heading = '';
  const blocks = (document.content ?? []).flatMap((block, index) => {
    const text = blockText(block).trim();
    if (block.type === 'heading') {
      heading = text;
      return [];
    }
    return text ? [{ index, heading, text }] : [];
  });
  const count = blocks.length >= 4 ? 2 : blocks.length >= 2 ? 1 : 0;
  return Array.from({ length: count }, (_, slot) => {
    const position = Math.round((blocks.length * (slot + 1)) / (count + 1)) - 1;
    const block = blocks[position]!;
    return {
      index: block.index,
      sourceText: [block.heading, block.text]
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 6000)
        .replace(/[\uD800-\uDBFF]$/, ''),
    };
  });
}
