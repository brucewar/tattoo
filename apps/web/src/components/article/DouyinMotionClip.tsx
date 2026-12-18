import { useState } from 'react';
import type { DouyinClip, DouyinScene, DouyinVideoProject } from '@tattoo/contracts';
import { Button, Input } from '../ui';

const clipStatus: Record<DouyinClip['state'], string> = {
  QUEUED: '等待提交',
  SUBMITTING: '正在提交至视频模型',
  POLLING: '正在等待模型生成',
  DOWNLOADING: '正在保存片段',
  READY: '片段已就绪',
  FAILED: '片段生成失败',
  UNCERTAIN: '提交结果待核对',
};

export const clipPending = (clip: DouyinClip | null | undefined) =>
  Boolean(clip && ['QUEUED', 'SUBMITTING', 'POLLING', 'DOWNLOADING'].includes(clip.state));

// Indices refer to the saved storyboard. An edited prompt must never preview its old clip.
export function matchingClip(project: DouyinVideoProject, scene: DouyinScene, index: number) {
  if (
    !scene.motionPrompt?.trim() ||
    scene.motionPrompt.trim() !== project.scenes[index]?.motionPrompt?.trim()
  )
    return null;
  return project.clips?.[index] ?? null;
}

function ClipPlayer({ index, url }: { index: number; url: string }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  return (
    <div className="douyin-clip-player">
      <video
        key={attempt}
        controls
        playsInline
        preload="none"
        src={url}
        aria-label={`分镜 ${index + 1} 的动态片段`}
        onError={() => setFailed(true)}
      />
      {failed && (
        <p role="alert">
          片段暂时无法播放。{' '}
          <Button
            type="link"
            size="small"
            onClick={() => {
              setFailed(false);
              setAttempt((value) => value + 1);
            }}
          >
            重新加载片段
          </Button>
        </p>
      )}
    </div>
  );
}

export function DouyinMotionClip({
  clip,
  index,
  disabled,
  saveFirst,
  submitting,
  onGenerate,
}: {
  clip: DouyinClip | null;
  index: number;
  disabled: boolean;
  saveFirst: boolean;
  submitting: boolean;
  onGenerate: (regenerate: boolean) => void;
}) {
  const retry = clip?.state === 'FAILED' || clip?.state === 'UNCERTAIN';
  const regenerate = retry || clip?.state === 'READY';
  const taskId = retry && clip.taskId?.trim();
  const resumeQuery = clip?.state === 'UNCERTAIN' && taskId;
  return (
    <div className="douyin-clip">
      {clip && (
        <p role="status">
          {clipStatus[clip.state]} · {clip.model}
        </p>
      )}
      {clip?.error && <p className="inline-error">{clip.error}</p>}
      {taskId && (
        <div className="form-field">
          <label htmlFor={`douyin-clip-task-${index}`}>服务商任务编号</label>
          <Input
            id={`douyin-clip-task-${index}`}
            readOnly
            value={taskId}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}
      {clip?.state === 'UNCERTAIN' && (
        <p className="form-note">
          {resumeQuery
            ? '继续查询会使用这个任务编号，获取视频服务的最新结果。'
            : '服务商可能已收到上次请求。再次提交可能重复计费。'}
        </p>
      )}
      {clip?.state === 'FAILED' && taskId && (
        <p className="form-note">可用这个编号到原视频服务核对。重试会提交新任务，可能再次计费。</p>
      )}
      {clip?.state === 'READY' && clip.previewUrl && (
        <ClipPlayer key={clip.previewUrl} index={index} url={clip.previewUrl} />
      )}
      <div>
        <Button
          size="small"
          disabled={disabled || clipPending(clip)}
          loading={submitting}
          onClick={() => onGenerate(regenerate)}
        >
          {saveFirst && '保存脚本并'}
          {resumeQuery
            ? '继续查询此镜'
            : retry
              ? '重试此镜'
              : regenerate
                ? '重新生成此镜'
                : '生成此镜'}
        </Button>
      </div>
    </div>
  );
}
