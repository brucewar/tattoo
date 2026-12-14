import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import {
  buildDouyinSubtitleTrack,
  renderDouyinVideo,
} from '../../apps/server/src/douyin/render-video';

function inspectStreams(filename: string) {
  return JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', filename], {
      encoding: 'utf8',
      windowsHide: true,
    }),
  ).streams;
}

function decodedSpeechPeak(filename: string) {
  const pcm = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', filename, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'],
    { windowsHide: true },
  );
  let peak = 0;
  for (let at = 0; at + 1 < pcm.length; at += 2) {
    peak = Math.max(peak, Math.abs(pcm.readInt16LE(at)));
  }
  return peak;
}

it('有图分镜和标题会自适应分页，最后一行修改的内容也会写入视频', () => {
  const title = '这是一条完整的长标题'.repeat(9) + '标题结尾';
  const visual = '用于分镜的文字'.repeat(22) + '画面结尾';
  const track = buildDouyinSubtitleTrack(
    title,
    { narration: '短句', visual, imagePath: 'local.png' },
    [],
    8,
  );
  const text = (style: string) =>
    track
      .split('\n')
      .filter((line) => line.startsWith('Dialogue:') && line.includes(',' + style + ','))
      .map((line) => line.replace(/^.*?,0,0,0,,\{[^}]*\}/u, '').replaceAll('\\N', ''))
      .join('');
  expect(text('Title')).toEqual(title);
  expect(text('Visual')).toEqual(visual);
  expect(track).toMatch(/Dialogue: 0,0:00:0[1-7]\.\d\d,0:00:08\.00,Visual/);
  const short = buildDouyinSubtitleTrack(
    '标题',
    { narration: '口播', visual: '短标题', imagePath: 'image.jpg' },
    [],
    2,
  );
  expect(short).toContain('\\fs42}短标题');
});

it('无口播的分镜不会留下半成品', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tattoo-empty-render-'));
  try {
    await expect(
      renderDouyinVideo(
        { title: '例子', scenes: [{ narration: ' ', visual: '一句话' }] },
        join(directory, 'out.mp4'),
      ),
    ).rejects.toThrow('缺少口播稿');
    expect(await readdir(directory)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('语音模型失败时保留错误，不会改用本机旁白发布成片', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tattoo-speech-failure-'));
  try {
    const inputs: string[] = [];
    const destination = join(directory, '成片.mp4');
    await expect(
      renderDouyinVideo(
        { title: '新口播', scenes: [{ narration: '我改好的开场白。', visual: '开场' }] },
        destination,
        {
          speechProvider: {
            async synthesize(text) {
              inputs.push(text);
              throw new Error('语音服务拒绝访问，请检查 API Key');
            },
          },
        },
      ),
    ).rejects.toThrow('语音服务拒绝访问');
    expect(inputs).toEqual(['我改好的开场白。']);
    expect(await readdir(directory)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.skipIf(process.env.TATTOO_TEST_DOUYIN_RENDER !== '1')(
  '逐句使用修改后的口播请求模型，按返回的 MP3 时长生成有声音轨和竖屏画面',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tattoo-model-narration-'));
    try {
      const sample = execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=550:duration=0.5',
          '-f',
          'mp3',
          'pipe:1',
        ],
        { windowsHide: true },
      );
      const inputs: string[] = [];
      const destination = join(directory, '成片.mp4');
      await renderDouyinVideo(
        {
          title: '修改后的标题',
          scenes: [
            { narration: '第一镜改用这个开头。继续看！', visual: '新的首镜' },
            { narration: '最后一句也改过了。', visual: '新的尾镜' },
          ],
        },
        destination,
        {
          speechProvider: {
            async synthesize(text) {
              inputs.push(text);
              return sample;
            },
          },
        },
      );
      expect(inputs).toEqual(['第一镜改用这个开头。', '继续看！', '最后一句也改过了。']);
      const [video, audio] = inspectStreams(destination);
      expect(video).toMatchObject({ codec_name: 'h264', width: 720, height: 1280 });
      expect(audio).toMatchObject({ codec_name: 'aac', channels: 1 });
      expect(Number(audio.duration)).toBeGreaterThanOrEqual(1.45);
      expect(Number(audio.duration)).toBeLessThan(1.9);
      expect(Math.abs(Number(audio.duration) - Number(video.duration))).toBeLessThan(0.12);
      expect(decodedSpeechPeak(destination)).toBeGreaterThan(500);
      expect(await readdir(directory)).toEqual(['成片.mp4']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  120_000,
);

it('动态模式始终要求每镜有本地生成视频，即使该镜也有文章图片', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tattoo-motion-missing-'));
  try {
    for (const videoPath of [
      undefined,
      '',
      'https://example.invalid/scene.mp4',
      join(directory, 'missing.mp4'),
    ]) {
      await expect(
        renderDouyinVideo(
          {
            title: '动态短片',
            visualMode: 'motion',
            scenes: [{ narration: '口播', visual: '分镜标题', imagePath: 'cover.png', videoPath }],
          },
          join(directory, 'out.mp4'),
        ),
      ).rejects.toThrow('第 1 个分镜缺少已下载的动态视频');
    }
    expect(await readdir(directory)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.skipIf(process.env.TATTOO_TEST_DOUYIN_RENDER !== '1')(
  '实渲染模型视频，核对循环后的画面变化、画幅和已编辑口播音轨',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tattoo-motion-render-'));
    try {
      const videoPath = join(directory, '生成镜头.mp4');
      const longVideoPath = join(directory, '长镜头.mp4');
      const destination = join(directory, '成片.mp4');
      const imagePath = join(directory, '封面.png');
      await sharp({ create: { width: 60, height: 80, channels: 3, background: 'green' } })
        .png()
        .toFile(imagePath);
      // A wide, half-second movie with a silent source track. Centre pixels
      // alternate red and blue without any subtitles or camera overlay.
      execFileSync(
        'ffmpeg',
        [
          '-nostdin',
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          "color=c=blue:s=96x64:r=12:d=0.5,drawbox=c=red:t=fill:enable='lt(t,0.25)'",
          '-f',
          'lavfi',
          '-i',
          'anullsrc=r=16000:cl=mono',
          '-t',
          '0.5',
          '-c:v',
          'libx264',
          '-threads',
          '1',
          '-c:a',
          'aac',
          videoPath,
        ],
        { windowsHide: true },
      );
      // A long second shot must end with its own short narration.
      execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-stream_loop',
          '23',
          '-i',
          videoPath,
          '-map',
          '0:v:0',
          '-c:v',
          'copy',
          longVideoPath,
        ],
        { windowsHide: true },
      );
      await renderDouyinVideo(
        {
          title: '动态成片',
          visualMode: 'motion',
          scenes: [
            { narration: '这是修改好的口播。', visual: '动态镜头', imagePath, videoPath },
            { narration: '好。', visual: '结尾', videoPath: longVideoPath },
          ],
        },
        destination,
      );
      const streams = inspectStreams(destination);
      expect(streams).toHaveLength(2);
      expect(streams[0]).toMatchObject({
        codec_name: 'h264',
        width: 1080,
        height: 1920,
        sample_aspect_ratio: '1:1',
      });
      expect(streams[1].codec_name).toBe('aac');
      expect(Number(streams[0].duration)).toBeGreaterThan(1);
      expect(Number(streams[0].duration)).toBeLessThan(12);
      expect(Math.abs(Number(streams[0].duration) - Number(streams[1].duration))).toBeLessThan(
        0.12,
      );
      const samples = execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-ss',
          '0.5',
          '-t',
          '1',
          '-i',
          destination,
          '-an',
          '-vf',
          'fps=12,crop=16:16,scale=1:1,format=rgb24',
          '-f',
          'rawvideo',
          'pipe:1',
        ],
        { windowsHide: true },
      );
      // Sample the central illustration after the source would already have
      // ended: changing captions, a still fallback or a frozen frame cannot pass.
      let changes = 0;
      let last = '';
      for (let i = 0; i + 2 < samples.length; i += 3) {
        const color =
          samples[i]! > samples[i + 2]! + 100
            ? 'red'
            : samples[i + 2]! > samples[i]! + 100
              ? 'blue'
              : '';
        if (color && last && color !== last) changes++;
        if (color) last = color;
      }
      expect(changes).toBeGreaterThanOrEqual(2);
      expect(decodedSpeechPeak(destination)).toBeGreaterThan(500);
      const badClip = join(directory, 'damaged.mp4');
      await writeFile(badClip, 'corrupt');
      const completed = await readFile(destination);
      await expect(
        renderDouyinVideo(
          {
            title: '动态短片',
            visualMode: 'motion',
            scenes: [{ narration: '重新生成', visual: '分镜', imagePath, videoPath: badClip }],
          },
          destination,
        ),
      ).rejects.toThrow('视频生成失败');
      expect(await readFile(destination)).toEqual(completed);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  300_000,
);

it.skipIf(process.env.TATTOO_TEST_DOUYIN_RENDER !== '1')(
  '实渲染图片和文字分镜，输出有声竖屏 MP4',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tattoo-render-'));
    try {
      const imagePath = join(directory, '题图.png');
      await sharp({ create: { width: 700, height: 400, channels: 3, background: '#556677' } })
        .png()
        .toFile(imagePath);
      const destination = join(directory, '成片.mp4');
      await renderDouyinVideo(
        {
          title: '短片测试',
          scenes: [
            { narration: '你好，欢迎观看。', visual: '第一幕', imagePath },
            { narration: '下次再见！', visual: '再见 {\\pos(0,0)}' },
          ],
        },
        destination,
      );
      const streams = inspectStreams(destination);
      expect(streams[0]).toMatchObject({ codec_name: 'h264', width: 720, height: 1280 });
      expect(streams[1]).toMatchObject({ codec_name: 'aac' });
      expect(Number(streams[1].duration)).toBeGreaterThan(1);
      expect(decodedSpeechPeak(destination)).toBeGreaterThan(500);
      expect(Math.abs(Number(streams[1].duration) - Number(streams[0].duration))).toBeLessThan(0.2);
      expect((await readdir(directory)).sort()).toEqual(['成片.mp4', '题图.png'].sort());
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  300_000,
);
