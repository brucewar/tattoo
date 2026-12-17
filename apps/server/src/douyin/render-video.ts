import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { SpeechProvider } from '../ai/speech-provider';

const execute = promisify(execFile);
const fps = 24;
const colors = ['0x193642', '0x33304A', '0x24392F', '0x40332D'];

interface RenderScene {
  narration: string;
  visual: string;
  /** An image resolved by the asset store. Never accept a client path or URL here. */
  imagePath?: string;
  /** Private, already downloaded MP4 from this scene's generation. Never a provider URL. */
  videoPath?: string;
}

interface Caption {
  text: string;
  start: number;
  end: number;
}

export class DouyinRenderError extends Error {
  override readonly name = 'DouyinRenderError';
}

// Windows has its own offline Mandarin voice. Pass the editable text through a Unicode
// file and SVSFIsNotXML, so even input resembling SAPI markup is only read aloud.
const windowsSpeechScript = [
  'Option Explicit',
  'Dim speaker, voices, stream, files, input',
  'Set speaker = CreateObject("SAPI.SpVoice")',
  'Set voices = speaker.GetVoices("Language=804")',
  'If voices.Count = 0 Then WScript.Quit 3',
  'Set speaker.Voice = voices.Item(0)',
  'Set files = CreateObject("Scripting.FileSystemObject")',
  'Set input = files.OpenTextFile("narration.txt", 1, False, -1)',
  'Set stream = CreateObject("SAPI.SpFileStream")',
  'stream.Open WScript.Arguments(0), 3, False',
  'Set speaker.AudioOutputStream = stream',
  'speaker.Speak input.ReadAll, 16',
  'stream.Close',
  'input.Close',
].join('\r\n');

async function run(
  command: string,
  args: string[],
  cwd: string,
  signal?: AbortSignal,
  failureMessage?: string,
) {
  try {
    const result = await execute(command, args, {
      cwd,
      signal,
      timeout: 300_000,
      killSignal: 'SIGKILL',
      windowsHide: true,
      maxBuffer: 1024 * 1024,
      encoding: 'utf8',
    });
    return result.stdout.trim();
  } catch (error) {
    signal?.throwIfAborted();
    const failure = error as { code?: number | string };
    if (command === 'cscript.exe' && failure.code === 3) {
      throw new DouyinRenderError(
        'Windows Worker 缺少中文语音。请安装中文（简体）桌面语音包，或使用 Tattoo Docker 镜像。',
      );
    }
    if (failure.code === 'ENOENT') {
      throw new DouyinRenderError(
        `视频生成缺少 ${command}。请使用新版 Tattoo 镜像，或在 Worker 主机安装该程序。`,
      );
    }
    throw new DouyinRenderError(
      failureMessage ??
        `视频生成失败（${command}）。请检查 Worker 的语音和视频依赖，以及分镜素材。`,
      { cause: error },
    );
  }
}

// ASS interprets braces and backslashes as formatting commands. Keep edited text literal.
function literal(value: string) {
  return value
    .replace(/[{}\\]/g, (char) => ({ '{': '｛', '}': '｝', '\\': '＼' })[char]!)
    .replace(/\s+/gu, ' ')
    .trim();
}

function charWidth(char: string) {
  return /^[\x00-\x7f]$/.test(char) ? 1 : 2;
}

function wrap(text: string, columns: number) {
  const lines: string[] = [];
  let line = '';
  let width = 0;
  for (const char of text) {
    const size = charWidth(char);
    if (width + size > columns) {
      lines.push(line.trim());
      line = '';
      width = 0;
    }
    line += char;
    width += size;
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

// Synthesize at natural clause breaks. Timing comes from the actual PCM speech, not a
// characters-per-second estimate, so edits to the narration keep the captions in sync.
function speechPhrases(text: string) {
  const phrases: string[] = [];
  for (const sentence of text.trim().match(/[^。！？!?；;\n]+[。！？!?；;]*|[。！？!?；;]+/gu) ??
    []) {
    let phrase = '';
    for (const clause of sentence.match(/[^，,、：:]+[，,、：:]*|[，,、：:]+/gu) ?? []) {
      if (phrase && wrap(phrase + clause, 52).length > 1) {
        phrases.push(phrase.trim());
        phrase = '';
      }
      phrase += clause;
    }
    if (phrase.trim()) phrases.push(phrase.trim());
  }
  return phrases.flatMap((phrase) => wrap(phrase, 52)).filter(Boolean);
}

function clock(seconds: number) {
  const ticks = Math.round(seconds * 100);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${Math.floor(ticks / 360000)}:${pad(Math.floor(ticks / 6000) % 60)}:${pad(Math.floor(ticks / 100) % 60)}.${pad(ticks % 100)}`;
}

// All narration is stored as PCM WAV. RIFF chunks can include LIST or fact before
// data, so read the actual chunk sizes instead of assuming a 44-byte header.
async function speechDuration(path: string) {
  const wave = await readFile(path);
  let byteRate = 0;
  if (wave.toString('ascii', 0, 4) === 'RIFF' && wave.toString('ascii', 8, 12) === 'WAVE') {
    for (let at = 12; at + 8 <= wave.length;) {
      const tag = wave.toString('ascii', at, at + 4);
      const size = wave.readUInt32LE(at + 4);
      at += 8;
      if (size > wave.length - at) break;
      if (tag === 'fmt ' && size >= 16) byteRate = wave.readUInt32LE(at + 8);
      if (tag === 'data' && size && byteRate) return size / byteRate;
      at += size + (size % 2);
    }
  }
  throw new DouyinRenderError('旁白生成失败，请检查口播稿。');
}

export function buildDouyinSubtitleTrack(
  title: string,
  scene: RenderScene,
  captions: Caption[],
  duration: number,
) {
  const font = process.platform === 'win32' ? 'Microsoft YaHei' : 'Noto Sans CJK SC';
  const event = (style: string, text: string, start = 0, end = duration) =>
    `Dialogue: 0,${clock(start)},${clock(end)},${style},,0,0,0,,${text}`;
  // Keep the regular size for short headings. Long edited text first gets a smaller
  // size within its safe area, then multiple timed pages rather than silent clipping.
  const headingEvents = (
    style: string,
    value: string,
    position: string,
    base: number,
    minimum: number,
    columns: number,
    height: number,
  ) => {
    const text = literal(value);
    let size = base;
    let lines: string[];
    let rows: number;
    for (;;) {
      lines = wrap(text, Math.floor((columns * base) / size));
      rows = Math.max(1, Math.floor(height / (size * 1.3)));
      if (lines.length <= rows || size === minimum) break;
      size = Math.max(size - 2, minimum);
    }
    const count = Math.ceil(lines.length / rows);
    const events: string[] = [];
    for (let page = 0; page < count; page++) {
      const body = lines.slice(page * rows, (page + 1) * rows).join('\\N');
      events.push(
        event(
          style,
          `{${position}\\fs${size}}${body}`,
          (duration * page) / count,
          (duration * (page + 1)) / count,
        ),
      );
    }
    return events;
  };
  const mainHeading =
    scene.videoPath || scene.imagePath
      ? headingEvents('Visual', scene.visual, '\\an4\\pos(50,920)\\bord2\\shad1', 42, 24, 27, 168)
      : headingEvents('Visual', scene.visual, '\\an4\\pos(50,598)', 55, 30, 20, 520);
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 720',
    'PlayResY: 1280',
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Title,${font},32,&H00F7F9FA,&H00FFFFFF,&H80302B22,&H80000000,0,0,0,0,100,100,0,0,1,1,0,7,50,55,76,1`,
    `Style: Visual,${font},55,&H00FFFFFF,&H00FFFFFF,&H80221810,&H80000000,-1,0,0,0,100,100,0,0,1,1,0,4,50,50,0,1`,
    `Style: Caption,${font},38,&H00FFFFFF,&H00FFFFFF,&H00131110,&H80000000,0,0,0,0,100,100,0,0,1,2.5,0,2,42,42,147,1`,
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...headingEvents('Title', title, '', 32, 24, 34, 116),
    ...mainHeading,
    ...captions.map((c) => event('Caption', wrap(literal(c.text), 30).join('\\N'), c.start, c.end)),
  ].join('\n');
}

export function douyinRenderWorkPath(outputPath: string) {
  const destination = resolve(outputPath);
  return join(dirname(destination), '.' + basename(destination) + '.work');
}

// Restrict generated assets to local MOV/MP4 video streams. The MOV demuxer also
// disables external QuickTime data references. Cover art and audio-only files do
// not qualify as moving video, even when their extension is .mp4.
const localMovie = ['-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0'];

function sceneMedia(scene: RenderScene, index: number) {
  if (scene.videoPath) {
    return {
      source: [...localMovie, '-stream_loop', '-1', '-threads', '2', '-i', scene.videoPath],
      filters: [
        // Crop in display aspect ratio before scaling to avoid stretching anamorphic footage.
        "crop=w='min(iw,ih*9/16/sar)':h='min(ih,iw*sar*16/9)'",
        'scale=1080:1920:flags=lanczos',
        'setsar=1',
        'setpts=PTS-STARTPTS',
        `fps=${fps}`,
      ],
    };
  }
  if (scene.imagePath) {
    return {
      source: [
        '-framerate',
        String(fps),
        '-pattern_type',
        'none',
        '-f',
        'image2',
        '-i',
        resolve(scene.imagePath),
      ],
      filters: [
        'scale=720:1280:force_original_aspect_ratio=increase',
        'crop=720:1280',
        'setsar=1',
        'loop=loop=-1:size=1:start=0',
        'drawbox=x=0:y=0:w=iw:h=200:color=black@0.62:t=fill',
        'drawbox=x=0:y=835:w=iw:h=445:color=black@0.70:t=fill',
      ],
    };
  }
  return {
    source: ['-f', 'lavfi', '-i', `color=c=${colors[index % colors.length]}:s=720x1280:r=${fps}`],
    filters: ['drawbox=x=0:y=840:w=iw:h=440:color=black@0.23:t=fill'],
  };
}

async function checkMotionScene(
  scene: RenderScene,
  index: number,
  cwd: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const filename = scene.videoPath;
  if (!filename || !isAbsolute(filename) || !(await stat(filename).catch(() => null))?.isFile()) {
    throw new DouyinRenderError(`第 ${index + 1} 个分镜缺少已下载的动态视频。`);
  }
  const summary = await run(
    'ffprobe',
    [
      '-v',
      'error',
      ...localMovie,
      '-select_streams',
      'V:0',
      '-show_entries',
      'stream=width,height,nb_frames',
      '-of',
      'json',
      filename,
    ],
    cwd,
    signal,
  );
  const stream = JSON.parse(summary).streams?.[0];
  if (stream?.width > 0 && stream.height > 0) {
    let frames = Number(stream.nb_frames);
    // Fragmented MP4 may have no indexed frame count. Verify only the first two
    // decoded frames, with no duplication, before putting this asset on a loop.
    if (!Number.isFinite(frames)) {
      const sample = await run(
        'ffmpeg',
        [
          '-nostdin',
          '-v',
          'error',
          '-xerror',
          ...localMovie,
          '-threads',
          '2',
          '-i',
          filename,
          '-map',
          '0:V:0',
          '-an',
          '-vf',
          'scale=2:2',
          '-frames:v',
          '2',
          '-fps_mode',
          'passthrough',
          '-f',
          'framecrc',
          'pipe:1',
        ],
        cwd,
        signal,
      );
      frames = sample.split('\n').filter((line) => /^\s*\d+,/.test(line)).length;
    }
    if (frames >= 2) return;
  }
  throw new DouyinRenderError(`第 ${index + 1} 个分镜没有可用的动态视频流。`);
}

type SpeechSource = Pick<SpeechProvider, 'synthesize'> | null;

export type RenderedNarration = { path: string; captions: Caption[] };

export async function synthesizeDouyinNarration(
  narration: string,
  outputPath: string,
  { signal, speechProvider }: { signal?: AbortSignal; speechProvider?: SpeechSource } = {},
): Promise<RenderedNarration> {
  const destination = resolve(outputPath);
  const work = douyinRenderWorkPath(destination);
  await mkdir(dirname(destination), { recursive: true });
  await mkdir(work);
  const audioFiles: string[] = [];
  try {
    const useWindowsVoice = !speechProvider && process.platform === 'win32';
    if (useWindowsVoice) await writeFile(join(work, 'speech.vbs'), windowsSpeechScript);
    const phrases = speechPhrases(narration);
    if (!phrases.length) throw new DouyinRenderError('请填写分镜口播稿。');
    const captions: Caption[] = [];
    let duration = 0;
    for (const phrase of phrases) {
      const audio = `speech-${audioFiles.length}.wav`;
      if (speechProvider) {
        const mp3 = await speechProvider.synthesize(phrase, signal);
        await writeFile(join(work, 'narration.mp3'), mp3);
        // Decode only MP3 and normalize every phrase before measuring durations and concatenating.
        await run(
          'ffmpeg',
          [
            '-nostdin',
            '-v',
            'error',
            '-xerror',
            '-abort_on',
            'empty_output',
            '-protocol_whitelist',
            'file',
            '-f',
            'mp3',
            '-i',
            'narration.mp3',
            '-map',
            '0:a:0',
            '-ac',
            '1',
            '-ar',
            '24000',
            '-c:a',
            'pcm_s16le',
            audio,
          ],
          work,
          signal,
          '语音模型返回的 MP3 无法解码，请检查语音服务后重试。',
        );
      } else if (useWindowsVoice) {
        await writeFile(join(work, 'narration.txt'), '\ufeff' + phrase, 'utf16le');
        await run('cscript.exe', ['//NoLogo', '//B', 'speech.vbs', audio], work, signal);
      } else {
        await writeFile(join(work, 'narration.txt'), phrase);
        await run(
          'espeak-ng',
          ['-b', '1', '-v', 'cmn', '-s', '160', '-w', audio, '-f', 'narration.txt'],
          work,
          signal,
        );
      }
      const seconds = await speechDuration(join(work, audio));
      captions.push({ text: phrase, start: duration, end: duration + seconds });
      duration += seconds;
      audioFiles.push(audio);
    }
    await writeFile(
      join(work, 'audio.list'),
      audioFiles.map((file) => "file '" + file + "'").join('\n'),
    );
    await run(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-xerror',
        '-f',
        'concat',
        '-i',
        'audio.list',
        '-ar',
        '24000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        'narration.wav',
      ],
      work,
      signal,
    );
    signal?.throwIfAborted();
    await rename(join(work, 'narration.wav'), destination);
    return { path: destination, captions };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** Render a self-contained, browser-playable H.264/AAC portrait MP4. The destination
 * becomes visible only after all scenes, voice clips, and the final mux succeed. */
export async function renderDouyinVideo(
  project: { title: string; scenes: RenderScene[]; visualMode?: 'motion' | 'still' },
  outputPath: string,
  {
    signal,
    speechProvider,
    narrationFor,
  }: {
    signal?: AbortSignal;
    speechProvider?: SpeechSource;
    narrationFor?: (index: number) => Promise<RenderedNarration>;
  } = {},
) {
  if (!project.scenes.length) throw new DouyinRenderError('请先填写分镜。');
  const destination = resolve(outputPath);
  await mkdir(dirname(destination), { recursive: true });
  const work = douyinRenderWorkPath(destination);
  await mkdir(work);
  const audioFiles: string[] = [];
  const videoFiles: string[] = [];
  let elapsed = 0;
  let totalFrames = 0;
  try {
    const motion =
      project.visualMode === 'motion' ||
      project.scenes.some((scene) => scene.videoPath !== undefined);
    if (motion) {
      for (const [index, scene] of project.scenes.entries()) {
        await checkMotionScene(scene, index, work, signal);
      }
    }
    for (const [index, scene] of project.scenes.entries()) {
      signal?.throwIfAborted();
      if (!scene.narration.trim())
        throw new DouyinRenderError(`第 ${index + 1} 个分镜缺少口播稿。`);
      const audio = `speech-${index}.wav`;
      const path = join(work, audio);
      const prepared = narrationFor
        ? await narrationFor(index)
        : await synthesizeDouyinNarration(scene.narration, path, { signal, speechProvider });
      if (narrationFor) await copyFile(prepared.path, path);
      const { captions } = prepared;
      const duration = await speechDuration(path);
      audioFiles.push(audio);
      elapsed += duration;
      const frames = Math.ceil(elapsed * fps) - totalFrames;
      totalFrames += frames;
      await writeFile(
        join(work, 'scene.ass'),
        buildDouyinSubtitleTrack(project.title, scene, captions, duration),
      );
      const { source, filters } = sceneMedia(scene, index);
      if (!motion) filters.push('drawbox=x=50:y=58:w=64:h=5:color=0xc9edba:t=fill');
      filters.push('ass=scene.ass');
      const video = `scene-${index}.mp4`;
      await run(
        'ffmpeg',
        [
          '-nostdin',
          '-hide_banner',
          '-loglevel',
          'error',
          '-xerror',
          '-abort_on',
          'empty_output',
          '-filter_threads',
          '2',
          ...source,
          '-map',
          '0:V:0',
          '-vf',
          filters.join(','),
          '-frames:v',
          String(frames),
          '-an',
          '-threads',
          '2',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          motion ? '19' : '21',
          '-pix_fmt',
          'yuv420p',
          video,
        ],
        work,
        signal,
      );
      videoFiles.push(video);
    }
    const playlist = (files: string[]) => files.map((f) => `file '${f}'`).join('\n');
    await writeFile(join(work, 'video.list'), playlist(videoFiles));
    await writeFile(join(work, 'audio.list'), playlist(audioFiles));
    await run(
      'ffmpeg',
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'concat',
        '-i',
        'video.list',
        '-f',
        'concat',
        '-i',
        'audio.list',
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '96k',
        '-metadata',
        'comment=AI-generated narration and storyboard',
        '-movflags',
        '+faststart',
        'finished.mp4',
      ],
      work,
      signal,
    );
    signal?.throwIfAborted();
    await rename(join(work, 'finished.mp4'), destination);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
