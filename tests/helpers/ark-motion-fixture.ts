import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import sharp from 'sharp';

// Draw a moving moon and two independent cloud layers. These small, repeatable
// shots stand in for the model output, so this E2E test never uses a paid API.
async function moonMovie(directory: string, warm: boolean) {
  const width = 360,
    height = 640,
    frames = 30;
  const stars = Array.from(
    { length: 53 },
    (_, i) =>
      `<circle cx="${(i * 53 + 41) % width}" cy="${(i * 79 + 11) % 340}" r="${i % 5 === 0 ? 1.1 : 0.6}"/>`,
  ).join('');
  const png: Buffer[] = [];
  for (let i = 0; i < frames; i++) {
    const phase = i / (frames - 1);
    const mx = warm ? 227 - phase * 18 : 118 + phase * 39;
    const my = warm ? 242 - phase * 23 : 360 - phase * 105;
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs><linearGradient id="sky" x2=".18" y2="1">
        <stop stop-color="${warm ? '#091328' : '#061626'}"/><stop offset=".68" stop-color="${warm ? '#66566c' : '#32617b'}"/><stop offset="1" stop-color="#f5a375"/>
      </linearGradient><radialGradient id="moon" cx=".4" cy=".3">
        <stop stop-color="#fff6d7"/><stop offset=".73" stop-color="#e7be86"/><stop offset="1" stop-color="#a77855"/>
      </radialGradient></defs>
      <rect width="360" height="640" fill="url(#sky)"/><g fill="#d2dfed" opacity=".85">${stars}</g>
      <g transform="translate(${mx} ${my}) scale(${warm ? 1.54 : 0.75})">
        <circle r="57" fill="#f3ce97" opacity=".06"/><circle r="51" fill="url(#moon)"/>
        <g fill="#9d8068" opacity=".32"><ellipse cx="-15" cy="-12" rx="11" ry="9"/><circle cx="19" cy="14" r="11"/><circle cx="14" cy="-19" r="5"/><ellipse cx="-20" cy="17" rx="6" ry="9"/></g>
      </g>
      <g transform="translate(${-12 - phase * 42} 0)" fill="#cad8de" opacity=".21">
        <path d="M-15 285 Q23 274 62 280 Q109 265 169 275 Q137 283 91 285 Q19 291 -15 285Z"/>
        <path d="M172 320 Q221 307 269 314 Q321 304 407 313 Q311 317 258 320Z"/>
      </g>
      <path fill="#34475a" d="M0 424 L58 397 91 411 146 371 190 405 239 384 292 403 360 355 V640 H0Z"/>
      <path fill="#223345" d="M0 453 L68 434 118 454 172 429 216 450 277 410 360 444 V640 H0Z"/>
      <path fill="#102132" d="M0 508 Q83 468 165 499 Q228 513 292 475 L360 455 V640 H0Z"/></svg>`;
    png.push(await sharp(Buffer.from(source)).png().toBuffer());
  }
  const path = join(directory, warm ? 'warm-fixture.mp4' : 'cool-fixture.mp4');
  execFileSync(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'image2pipe',
      '-framerate',
      '12',
      '-c:v',
      'png',
      '-i',
      'pipe:0',
      '-an',
      '-threads',
      '2',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      path,
    ],
    { input: Buffer.concat(png), windowsHide: true, timeout: 90000 },
  );
  return readFile(path);
}

export async function startArkMotionFixture(directory: string) {
  const requests: { prompt: string; polls: number; downloads: number }[] = [];
  const movies = new Map<boolean, Promise<Buffer>>();
  const secret = 'local-motion-fixture-key';
  const base = '/api/v3/contents/generations/tasks';
  let origin = '';
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://fixture.local').pathname;
    const json = (value: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    try {
      if (path === base || path.startsWith(base + '/')) {
        if (req.headers.authorization !== 'Bearer ' + secret)
          return json({ error: 'invalid fixture key' }, 401);
        if (req.method === 'POST' && path === base) {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const body = JSON.parse(Buffer.concat(chunks).toString());
          const prompt = body.content?.[0]?.text;
          if (
            typeof prompt !== 'string' ||
            body.model !== 'fixture-ark-motion' ||
            body.ratio !== '9:16'
          )
            return json({ error: 'invalid task request' }, 422);
          requests.push({ prompt, polls: 0, downloads: 0 });
          return json({ id: 'fixture-' + requests.length });
        }
        const id = path.slice(base.length + 1);
        const task = requests[Number(id.replace(/^fixture-/u, '')) - 1];
        if (req.method === 'GET' && task) {
          task.polls++;
          if (task.polls === 1) return json({ id, status: 'running' });
          if (task.prompt.includes('模拟失败')) return json({ id, status: 'failed' });
          return json({
            id,
            status: 'succeeded',
            content: { video_url: origin + '/media/' + id + '.mp4' },
          });
        }
      }
      const match = /^\/media\/fixture-(\d+)\.mp4$/u.exec(path);
      const task = match && requests[Number(match[1]) - 1];
      if (req.method === 'GET' && task) {
        if (req.headers.authorization)
          return json({ error: 'unexpected credential on media' }, 400);
        task.downloads++;
        const warm = task.prompt.includes('暖金');
        if (!movies.has(warm)) movies.set(warm, moonMovie(directory, warm));
        const bytes = await movies.get(warm)!;
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': bytes.length });
        res.end(bytes);
        return;
      }
      json({ error: 'unknown fixture route' }, 404);
    } catch {
      json({ error: 'invalid fixture request or media' }, 500);
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法启动本地模拟方舟服务');
  origin = 'http://127.0.0.1:' + address.port;
  return {
    baseUrl: origin + '/api/v3',
    secret,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    },
  };
}
