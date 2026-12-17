import { z } from 'zod';

const line = (length: number, label: string) =>
  z
    .string()
    .trim()
    .min(1, `请填写${label}`)
    .max(length, `${label}最多 ${length} 字符`)
    .refine(
      (text) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u.test(text),
      `${label}含无效字符`,
    );

export const douyinScript = z
  .object({
    title: line(100, '视频标题'),
    scenes: z
      .array(
        z
          .object({
            sceneId: z.string().uuid().optional(),
            narration: line(300, '口播稿'),
            visual: line(160, '屏显文案'),
            motionPrompt: z.union([z.literal(''), line(1600, '画面描述')]).optional(),
          })
          .strict(),
      )
      .min(1, '至少需要一个分镜')
      .max(12, '最多支持 12 个分镜'),
  })
  .strict();

export const douyinScriptRequest = z.object({ requestKey: z.string().uuid() }).strict();
const versioned = z.object({ version: z.number().int().positive() });
export const douyinRenderRequest = versioned
  .extend({ mode: z.enum(['local', 'ai']).optional() })
  .strict();
export const douyinClipRequest = versioned
  .extend({
    requestKey: z.string().uuid(),
    regenerate: z.boolean().optional(),
  })
  .strict();
export const douyinNarrationRequest = douyinClipRequest;
export type DouyinNarration = {
  state: 'QUEUED' | 'RUNNING' | 'READY' | 'FAILED';
  previewUrl: string | null;
  error: string | null;
};
export const douyinEditRequest = douyinScript.merge(versioned).strict();
export type DouyinClipState =
  'QUEUED' | 'SUBMITTING' | 'POLLING' | 'DOWNLOADING' | 'READY' | 'FAILED' | 'UNCERTAIN';
export type DouyinClip = {
  state: DouyinClipState;
  taskId?: string | null;
  previewUrl: string | null;
  error: string | null;
  model: string;
};
export type DouyinVideoMode = 'local' | 'ai';
export type DouyinScript = z.infer<typeof douyinScript>;
export type DouyinScene = DouyinScript['scenes'][number];
export type DouyinVideoState =
  | 'SCRIPT_PENDING'
  | 'SCRIPT_FAILED'
  | 'DRAFT'
  | 'RENDER_PENDING'
  | 'RENDERING'
  | 'RENDER_FAILED'
  | 'READY';
export type DouyinVideoProject = DouyinScript & {
  id: string;
  articleId: string;
  revisionId: string;
  version: number;
  state: DouyinVideoState;
  error: string | null;
  previewUrl: string | null;
  downloadUrl: string | null;
  mode?: DouyinVideoMode;
  renderModelVersion?: number | null;
  videoModel?: { model: string; version: number } | null;
  renderSpeechModelVersion?: number | null;
  speechModel?: { model: string; voice: string; version: number } | null;
  clips?: (DouyinClip | null)[];
  narrations?: (DouyinNarration | null)[];
  updatedAt: string;
};
