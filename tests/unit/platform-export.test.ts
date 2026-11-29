import { describe, expect, it } from 'vitest';
import type { DocumentNode, Revision } from '@tattoo/contracts';
import { planPlatformExport } from '../../apps/web/src/components/article/platform-export';

const cover = 'd7620636-2f2c-4a29-afaa-e54879660c03';
const photo = 'd7620636-2f2c-4a29-afaa-e54879660c04';
const text = (value: string, marks?: DocumentNode['marks']): DocumentNode => ({
  type: 'text',
  text: value,
  marks,
});
const paragraph = (...content: DocumentNode[]): DocumentNode => ({ type: 'paragraph', content });
const image = (assetId: string, alt: string): DocumentNode => ({
  type: 'image',
  attrs: { assetId, alt },
});
function saved(...content: DocumentNode[]): Revision {
  return {
    id: 'revision-id',
    articleId: 'article-id',
    version: 4,
    createdAt: '2026-11-29T10:00:00Z',
    title: '周末随笔',
    digest: '冬日散步',
    author: '小林',
    sourceUrl: 'https://example.org/notes',
    coverId: cover,
    document: { type: 'doc', content },
  };
}

describe('saved revision platform exports', () => {
  it('keeps repeated and nested images in their document positions while packaging each asset once', () => {
    const revision = saved(
      image(photo, '第一处'),
      { type: 'blockquote', content: [paragraph(text('第二处')), image(cover, '相同的封面')] },
      image(photo, '最后一处'),
    );
    const plan = planPlatformExport(revision, 'zhihu');
    expect(plan.renderText()).toContain('〔配图 2 · 第一处〕');
    expect(plan.renderText()).not.toContain('images/');
    expect(plan.assets).toEqual([
      { assetId: cover, basename: 'images/01-cover', role: 'cover' },
      { assetId: photo, basename: 'images/02-image', role: 'body' },
    ]);
    const paths = new Map([
      [cover, 'images/01-cover.png'],
      [photo, 'images/02-image.jpg'],
    ]);
    expect(plan.renderText(paths)).toContain(
      '![第一处](images/02-image.jpg)\n\n> 第二处\n> \n> ![相同的封面](images/01-cover.png)\n\n![最后一处](images/02-image.jpg)',
    );
    paths.delete(cover);
    expect(() => plan.renderText(paths)).toThrow('缺少正文图片路径');
  });

  it('preserves headings, emphasis, nested lists, links and code without interpreting literal HTML or fences', () => {
    const revision = saved(
      { type: 'heading', attrs: { level: 2 }, content: [text('开头')] },
      paragraph(
        text('<img> & [示例]'),
        { type: 'hardBreak' },
        text('格式', [
          { type: 'bold' },
          { type: 'italic' },
          { type: 'underline' },
          { type: 'strike' },
        ]),
      ),
      {
        type: 'orderedList',
        attrs: { start: 3 },
        content: [
          {
            type: 'listItem',
            content: [
              paragraph(
                text('参考', [{ type: 'link', attrs: { href: 'https://example.org/a(b)' } }]),
              ),
              {
                type: 'bulletList',
                content: [
                  { type: 'listItem', content: [paragraph(text('命令`行', [{ type: 'code' }]))] },
                ],
              },
            ],
          },
        ],
      },
      { type: 'horizontalRule' },
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [text('before\n```\nafter')] },
    );
    const markdown = planPlatformExport(revision, 'zhihu').renderText();
    expect(markdown).toContain('# 周末随笔\n\n作者：小林\n\n摘要：冬日散步\n\n## 开头');
    expect(markdown).toContain('&lt;img&gt; &amp; \\[示例\\]  \n~~<u>***格式***</u>~~');
    expect(markdown).toContain('3. [参考](<https://example.org/a(b)>)\n\n   - `` 命令`行 ``');
    expect(markdown).toContain('---\n\n````ts\nbefore\n```\nafter\n````');
  });

  it('exports a Juejin tutorial with fenced code and relative images at their original positions', () => {
    const revision = saved(
      { type: 'heading', attrs: { level: 2 }, content: [text('复现步骤')] },
      image(photo, '运行前'),
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [text('const fence = "```";')] },
      image(photo, '运行后'),
    );
    const plan = planPlatformExport(revision, 'juejin');
    expect(plan.textFileName).toBe('article.md');
    expect(plan.assets.map((asset) => asset.assetId)).toEqual([cover, photo]);
    expect(plan.renderText()).toContain('〔配图 2 · 运行前〕');
    const paths = new Map([
      [cover, 'images/01-cover.png'],
      [photo, 'images/02-image.jpg'],
    ]);
    expect(plan.renderText(paths)).toBe(
      [
        '# 周末随笔',
        '作者：小林',
        '摘要：冬日散步',
        '## 复现步骤',
        '![运行前](images/02-image.jpg)',
        '````ts\nconst fence = "```";\n````',
        '![运行后](images/02-image.jpg)',
        '[原文链接](<https://example.org/notes>)\n',
      ].join('\n\n'),
    );
  });

  it('produces pasteable Xiaohongshu text and numbered, separately uploadable images', () => {
    const revision = saved(
      { type: 'heading', attrs: { level: 3 }, content: [text('第一站')] },
      paragraph(
        text('攻略', [
          { type: 'bold' },
          { type: 'link', attrs: { href: 'https://example.org/links' } },
        ]),
        { type: 'hardBreak' },
        text('步行十分钟'),
      ),
      image(photo, '一张远景'),
      paragraph(text('下一站')),
    );
    const plan = planPlatformExport(revision, 'xiaohongshu');
    expect(plan.textFileName).toBe('note.txt');
    expect(plan.renderText()).toBe(
      '周末随笔\n\n第一站\n\n攻略（https://example.org/links）\n步行十分钟\n\n下一站\n\n原文链接：https://example.org/notes\n',
    );
    expect(plan.assets.map((asset) => asset.assetId)).toEqual([cover, photo]);
  });

  it('also exports text-only drafts and refuses unsupported content instead of dropping it', () => {
    const revision = { ...saved(paragraph(text('第一版'))), coverId: null };
    const plan = planPlatformExport(revision, 'zhihu');
    expect(plan.textFileName).toBe('article.md');
    expect(plan.assets).toEqual([]);
    expect(plan.renderText()).toContain('第一版');
    expect(() => planPlatformExport(saved({ type: 'unknownNode' }), 'zhihu')).toThrow();
  });
});
