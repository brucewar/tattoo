import type { DouyinNarration, DouyinScene, DouyinVideoProject } from '@tattoo/contracts';
import { useState } from 'react';
import { Alert, Button } from '../ui';

export const narrationPending = (audio: DouyinNarration | null) =>
  audio?.state === 'QUEUED' || audio?.state === 'RUNNING';

export function matchingNarration(project: DouyinVideoProject, scene: DouyinScene, index: number) {
  const savedIndex = scene.sceneId
    ? project.scenes.findIndex((saved) => saved.sceneId === scene.sceneId)
    : index;
  return project.scenes[savedIndex]?.narration.trim() === scene.narration.trim()
    ? (project.narrations?.[savedIndex] ?? null)
    : null;
}

export function DouyinSceneNarration({
  audio,
  index,
  saveFirst,
  disabled,
  submitting,
  onGenerate,
}: {
  audio: DouyinNarration | null;
  index: number;
  saveFirst: boolean;
  disabled: boolean;
  submitting: boolean;
  onGenerate: (regenerate: boolean) => void;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const ready = audio?.state === 'READY';
  const pending = narrationPending(audio);
  const failed = audio?.state === 'FAILED';
  const label = ready ? '重配此镜' : failed ? '重试此镜配音' : '生成此镜配音';
  return (
    <div className="douyin-narration">
      {ready && audio.previewUrl && (
        <audio
          key={audio.previewUrl}
          className="douyin-audio-preview"
          aria-label={`试听分镜 ${index + 1} 配音`}
          controls
          preload="none"
          src={audio.previewUrl}
          onError={() => setFailedUrl(audio.previewUrl)}
        />
      )}
      {ready && failedUrl && failedUrl === audio.previewUrl && (
        <Alert type="warning" showIcon message="这段配音无法播放，可重配此镜。" />
      )}
      {failed && <Alert type="error" showIcon message={audio.error ?? '分镜配音失败。'} />}
      {pending ? (
        <span role="status">{audio?.state === 'RUNNING' ? '正在配音…' : '配音已排队…'}</span>
      ) : (
        <Button
          size="small"
          disabled={disabled}
          loading={submitting}
          onClick={() => onGenerate(ready)}
        >
          {saveFirst ? '保存并' : ''}
          {label}
        </Button>
      )}
    </div>
  );
}
