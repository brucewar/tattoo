import { describe, expect, it } from 'vitest';
import type { DocumentNode } from '@tattoo/contracts';
import { renderZhihuArticle, zhihuProblems } from '../../apps/server/src/platforms/zhihu/renderer';

describe('知乎文章预览及最终排版', () => {
  it('本地与上传回执渲染相同文字，代码和图片说明保持转义', () => {
    const id = '4d88ca74-ab7b-477e-814b-5fa8c47b77dd';
    const doc: DocumentNode = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '<标题>' }] },
        {
          type: 'codeBlock',
          attrs: { language: 'ts' },
          content: [{ type: 'text', text: 'const data = "<img>";' }],
        },
        { type: 'image', attrs: { assetId: id, alt: '"图片<说明>"' } },
      ],
    };
    const text = '<h2>&lt;标题&gt;</h2><pre lang="ts">const data = &quot;&lt;img&gt;&quot;;</pre>';
    const preview = renderZhihuArticle(doc);
    expect(preview).toContain(text);
    expect(preview).toContain('/api/v1/assets/' + id);
    const url = 'https://pic1.zhimg.com/test.png?x=1&y=2';
    const html = renderZhihuArticle(
      doc,
      new Map([
        [
          id,
          {
            mediaKey: 'fixture',
            url,
            originalUrl: url,
            width: 500,
            height: 300,
            watermark: 'original',
            watermarkUrl: '',
          },
        ],
      ]),
    );
    expect(html).toContain(text);
    expect(html).toContain('data-caption="&quot;图片&lt;说明&gt;&quot;"');
    expect(html).toContain('data-rawwidth="500"');
    expect(html).toContain('src="https://pic1.zhimg.com/test.png?x=1&amp;y=2"');
    expect(html).not.toContain('/api/');
    expect(() => renderZhihuArticle(doc, new Map())).toThrow('配图');
  });
  it('按 Unicode 字符校验知乎标题、正文字数和图片注释，拒绝静默截短', () => {
    const doc = (text: string): DocumentNode => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    });
    expect(zhihuProblems('🙂'.repeat(100), doc('🙂'.repeat(9)))).toEqual([]);
    expect(zhihuProblems('一行\n两行', doc('测试'))).toHaveLength(2);
    expect(zhihuProblems('标题', doc('字'.repeat(100001))).join('')).toContain('100000');
    const imageDoc = doc('正文至少需要九个完整字符');
    imageDoc.content!.push({
      type: 'image',
      attrs: { assetId: '4d88ca74-ab7b-477e-814b-5fa8c47b77dd', alt: '字'.repeat(141) },
    });
    expect(zhihuProblems('标题', imageDoc).join('')).toContain('140');
  });
});
