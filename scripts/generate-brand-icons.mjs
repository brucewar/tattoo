import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

// Keep every application icon on the same geometry as the production mark.
const mark = await readFile(
  new URL('../apps/web/src/assets/tattoo-mark.svg', import.meta.url),
  'utf8',
);
const shape = mark.slice(mark.indexOf('>') + 1, mark.lastIndexOf('</svg>'));
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="14" fill="#263D31"/>
  <g transform="translate(6.4 6.4) scale(.8)">${shape.replace('#263D31', '#F4F6F5')}</g>
</svg>\n`;
const publicDirectory = new URL('../apps/web/public/', import.meta.url);
await writeFile(new URL('favicon.svg', publicDirectory), icon);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const [size, name] of [
    [16, 'favicon-16.png'],
    [32, 'favicon-32.png'],
    [180, 'apple-touch-icon.png'],
  ]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<style>html,body{margin:0;width:100%;height:100%}svg{display:block;width:100%;height:100%}</style>${icon}`,
    );
    await page.screenshot({
      path: fileURLToPath(new URL(name, publicDirectory)),
      omitBackground: true,
    });
  }
} finally {
  await browser.close();
}
