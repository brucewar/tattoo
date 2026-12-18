import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  douyinScript,
  type Article,
  type DouyinScene,
  type DouyinScript,
  type DouyinVideoMode,
  type DouyinVideoProject,
} from '@tattoo/contracts';
import { api, ApiError, errorMessage, jsonRequest, requestId } from '../../api';
import { Alert, Button, Input, Radio, Sheet } from '../ui';
import { clipPending, DouyinMotionClip, matchingClip } from './DouyinMotionClip';
import { DouyinSceneNarration, narrationPending, matchingNarration } from './DouyinSceneNarration';
import { isDemo } from '../../demo/mode';
import { DouyinVideoSampleSheet } from './DouyinVideoSampleSheet';
import { SavedRevisionSelect } from './SavedRevisionSelect';
import './douyin-video.css';

const progressText: Partial<Record<DouyinVideoProject['state'], string>> = {
  SCRIPT_PENDING: '正在根据文章生成口播稿和分镜…',
  RENDER_PENDING: '视频已加入制作队列…',
  RENDERING: '正在合成配音、字幕和画面…',
};

const hasPendingWork = (project: DouyinVideoProject | null) =>
  Boolean(
    project &&
    (progressText[project.state] ||
      project.clips?.some(clipPending) ||
      project.narrations?.some(narrationPending)),
  );
const scriptSignature = (script: DouyinScript) => JSON.stringify([script.title, script.scenes]);

export function DouyinVideo({
  article,
  articleDirty,
  opener,
  onConfigureModels,
  onClose,
  onDirtyChange,
}: {
  article: Article;
  articleDirty: boolean;
  opener: RefObject<HTMLElement | null>;
  onConfigureModels: (capability: 'video' | 'speech') => void;
  onClose: () => void;
  onDirtyChange: (value: boolean) => void;
}) {
  const [revisionId, setRevisionId] = useState(article.revisionId);
  const [dirty, setDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  if (isDemo) return <DouyinVideoSampleSheet opener={opener} onClose={onClose} />;
  const mayLeave = () => !dirty || window.confirm('离开将放弃尚未保存的视频脚本修改。确定继续吗？');
  return (
    <Sheet
      open
      title="制作抖音视频"
      returnFocusRef={opener}
      footer={null}
      closable={!submitting}
      onCancel={() => {
        if (mayLeave()) onClose();
      }}
    >
      {articleDirty && (
        <Alert type="warning" message="文章有未保存修改，本次制作使用下方选定的已保存修订。" />
      )}
      <SavedRevisionSelect
        article={article}
        id="douyin-revision"
        label="文章修订"
        value={revisionId}
        disabled={submitting}
        onChange={(next) => {
          if (mayLeave()) setRevisionId(next);
        }}
      />
      <VideoPanel
        key={revisionId}
        articleId={article.id}
        revisionId={revisionId}
        onConfigureModels={onConfigureModels}
        onDirtyChange={setDirty}
        onSubmitting={setSubmitting}
      />
    </Sheet>
  );
}

function VideoPanel({
  articleId,
  revisionId,
  onConfigureModels,
  onDirtyChange,
  onSubmitting,
}: {
  articleId: string;
  revisionId: string;
  onConfigureModels: (capability: 'video' | 'speech') => void;
  onDirtyChange: (value: boolean) => void;
  onSubmitting: (value: boolean) => void;
}) {
  const base = `/articles/${articleId}/revisions/${revisionId}/douyin`;
  const [project, setProject] = useState<DouyinVideoProject | null>(null);
  const [edits, setEdits] = useState<DouyinScript | null>(null);
  const [selectedMode, setSelectedMode] = useState<DouyinVideoMode | null>(null);
  const mode = selectedMode ?? project?.mode ?? 'local';
  const aiMode = mode === 'ai';
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [action, setAction] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [previewError, setPreviewError] = useState(false);
  const discardOnLoad = useRef(false);
  const key = useRef('');
  const mediaKeys = useRef(new Map<string, string>());
  const editBase = useRef<string | null>(null);
  const reading = useRef<AbortController | null>(null);
  const writing = useRef<AbortController | null>(null);
  const script = edits ?? project;
  const dirty = Boolean(
    edits &&
    project &&
    (edits.title !== project.title ||
      JSON.stringify(edits.scenes) !== JSON.stringify(project.scenes)),
  );
  const editing = Boolean(project && ['DRAFT', 'RENDER_FAILED', 'READY'].includes(project.state));
  const locked = Boolean(action || loading || loadError);
  const validation =
    editing && script
      ? douyinScript.safeParse({ title: script.title, scenes: script.scenes })
      : undefined;
  const valid = validation?.success;
  const clips =
    project && script ? script.scenes.map((scene, i) => matchingClip(project, scene, i)) : [];
  const invalidClips = clips.some(
    (clip) => clip?.state === 'FAILED' || clip?.state === 'UNCERTAIN',
  );
  const missingPrompt = script?.scenes.some((scene) => !scene.motionPrompt?.trim());
  const canRender = !aiMode || (project?.videoModel && !missingPrompt && !invalidClips);

  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => writing.current?.abort(), []);

  // A clip can finish while the user edits another scene. Polling only adopts a compatible script.
  useEffect(() => {
    const controller = new AbortController();
    reading.current = controller;
    let timer: number | undefined;
    async function read() {
      if (controller.signal.aborted) return;
      try {
        const next = await api<DouyinVideoProject | null>(base, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (
          !discardOnLoad.current &&
          editBase.current !== null &&
          (!next || scriptSignature(next) !== editBase.current)
        ) {
          setLoadError(
            '脚本已在另一处修改。本地输入已保留，请先复制要保留的内容，再读取最新状态。',
          );
          return;
        }
        setProject(next);
        setLoadError('');
        if (next) key.current = '';
        if (discardOnLoad.current) {
          mediaKeys.current.clear();
          editBase.current = null;
          setEdits(null);
          discardOnLoad.current = false;
        }
        if (hasPendingWork(next)) timer = window.setTimeout(read, 1500);
      } catch (failure) {
        if (!controller.signal.aborted) setLoadError(errorMessage(failure));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [base, refresh]);

  function reload() {
    if (dirty && !window.confirm('读取服务器上的脚本将替换当前修改。确定继续吗？')) return;
    discardOnLoad.current = true;
    setLoading(true);
    setError('');
    setNotice('');
    setRefresh((value) => value + 1);
  }

  function change(value: Partial<DouyinScript>) {
    if (!script || !project) return;
    const draft = { title: script.title, scenes: script.scenes, ...value };
    const saved = scriptSignature(project);
    const changed = scriptSignature(draft) !== saved;
    editBase.current = changed ? saved : null;
    setEdits(changed ? draft : null);
    setNotice('');
  }

  function updateScene(index: number, patch: Partial<DouyinScene>) {
    if (script)
      change({
        scenes: script.scenes.map((item, i) => (i === index ? { ...item, ...patch } : item)),
      });
  }

  async function submit(
    kind: 'script' | 'save' | 'render' | 'clip' | 'narration',
    index = -1,
    regenerate = false,
  ) {
    if (writing.current || locked) return;
    reading.current?.abort();
    const controller = new AbortController();
    writing.current = controller;
    setAction(kind === 'clip' || kind === 'narration' ? `${kind}-${index}` : kind);
    onSubmitting(true);
    setError('');
    setNotice('');
    let next = project;
    try {
      if (kind === 'script') {
        if (!key.current) key.current = requestId();
        next = await api<DouyinVideoProject>(`${base}/script`, {
          method: 'POST',
          ...jsonRequest({ requestKey: key.current }),
          signal: controller.signal,
        });
        key.current = '';
      } else {
        if (!next || !script || !valid) return;
        if (dirty) {
          next = await api<DouyinVideoProject>(base, {
            method: 'PATCH',
            ...jsonRequest({ version: next.version, title: script.title, scenes: script.scenes }),
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          setProject(next);
          editBase.current = null;
          setEdits(null);
          setNotice('脚本已保存。');
        }
        if (kind === 'render') {
          next = await api<DouyinVideoProject>(`${base}/render`, {
            method: 'POST',
            ...jsonRequest({ version: next.version, mode }),
            signal: controller.signal,
          });
        } else if (kind === 'clip' || kind === 'narration') {
          const signature = JSON.stringify([kind, next.version, index, regenerate]);
          const requestKey = mediaKeys.current.get(signature) ?? requestId();
          mediaKeys.current.set(signature, requestKey);
          const endpoint = kind === 'clip' ? 'generate' : 'narration';
          next = await api<DouyinVideoProject>(`${base}/scenes/${index}/${endpoint}`, {
            method: 'POST',
            ...jsonRequest({ version: next.version, requestKey, regenerate }),
            signal: controller.signal,
          });
          mediaKeys.current.delete(signature);
        }
      }
      if (controller.signal.aborted) return;
      setProject(next);
      setPreviewError(false);
    } catch (failure) {
      if (controller.signal.aborted) return;
      const message = errorMessage(failure);
      if (failure instanceof ApiError && failure.status === 409) {
        setLoadError(`任务或脚本已在另一处更新。请先复制要保留的修改，再读取最新状态。${message}`);
      } else {
        setError(message);
      }
    } finally {
      writing.current = null;
      if (!controller.signal.aborted) {
        if (hasPendingWork(next)) setRefresh((value) => value + 1);
        setAction('');
        onSubmitting(false);
      }
    }
  }

  const ready = project?.state === 'READY' && (project.mode ?? 'local') === mode && !dirty;
  const modelChanged = Boolean(
    aiMode && project?.videoModel && project.renderModelVersion !== project.videoModel.version,
  );
  const speechChanged =
    (project?.renderSpeechModelVersion ?? null) !== (project?.speechModel?.version ?? null);
  const currentVideoReady =
    ready &&
    !speechChanged &&
    (!aiMode || (!modelChanged && clips.every((clip) => clip?.state === 'READY')));
  return (
    <div className="douyin-panel">
      {loading && <p role="status">正在读取视频任务…</p>}
      {loadError && (
        <Alert
          type="error"
          message={loadError}
          action={
            <Button size="small" disabled={loading} onClick={reload}>
              读取最新状态
            </Button>
          }
        />
      )}
      {error && (
        <Alert
          type="error"
          message={error}
          action={
            <Button size="small" onClick={reload}>
              核对任务状态
            </Button>
          }
        />
      )}
      {!loading && !loadError && (!project || project.state === 'SCRIPT_FAILED') && (
        <>
          {project?.state === 'SCRIPT_FAILED' && (
            <Alert type="error" message={project.error || '脚本生成失败。'} />
          )}
          <p className="form-note">
            用已配置的文本模型把文章改写为口播稿和分镜。你可以在制作视频前逐镜修改。
          </p>
          <div>
            <Button
              type="primary"
              loading={action === 'script'}
              onClick={() => void submit('script')}
            >
              {project ? '重新生成口播稿和分镜' : '生成口播稿和分镜'}
            </Button>
          </div>
        </>
      )}
      {project && progressText[project.state] && (
        <div role="status">
          <strong>{progressText[project.state]}</strong>
          <p className="form-note">关闭面板后任务会继续，再次打开此修订可查看进度。</p>
        </div>
      )}
      {project?.state === 'RENDER_FAILED' && (
        <Alert type="error" message={project.error || '视频制作失败，可调整脚本后重试。'} />
      )}
      {ready && project.previewUrl && project.downloadUrl && (
        <section className="douyin-preview" aria-label="成片预览">
          <h3>成片预览</h3>
          {modelChanged && (
            <p className="form-note">
              这里预览的是上次生成的成片。当前视频模型配置已更新，可用新配置重新生成。
            </p>
          )}
          {speechChanged && (
            <p className="form-note">配音设置已更改。重新生成视频即可使用当前音色。</p>
          )}
          <video
            key={`${project.version}-${previewAttempt}`}
            aria-label="抖音视频预览"
            controls
            playsInline
            preload="metadata"
            src={project.previewUrl}
            onError={() => setPreviewError(true)}
          />
          {previewError && (
            <Alert
              type="warning"
              message="浏览器未能播放视频。可重试预览，或下载后在本机播放。"
              action={
                <Button
                  size="small"
                  onClick={() => {
                    setPreviewError(false);
                    setPreviewAttempt((v) => v + 1);
                  }}
                >
                  重试预览
                </Button>
              }
            />
          )}
          <a className="douyin-download" href={project.downloadUrl} download>
            下载 MP4
          </a>
          <p className="form-note">
            下载后可自行上传抖音，在发布页点「添加自主声明」，选择「内容由 AI 生成」。
          </p>
        </section>
      )}
      {ready && (!project.previewUrl || !project.downloadUrl) && (
        <Alert
          type="error"
          message="服务尚未返回完整的视频文件地址。"
          action={
            <Button size="small" onClick={reload}>
              重新读取
            </Button>
          }
        />
      )}
      {project && script && script.scenes.length > 0 && (
        <>
          <div className="form-field">
            <span className="field-label">画面来源</span>
            <Radio.Group
              aria-label="画面来源"
              value={mode}
              disabled={!editing || Boolean(action)}
              onChange={(event) => {
                setSelectedMode(event.target.value === 'ai' ? 'ai' : 'local');
                setPreviewError(false);
              }}
            >
              <Radio value="local">文章配图</Radio>
              <Radio value="ai">AI 动态画面</Radio>
            </Radio.Group>
          </div>
          <p className="form-note">
            {aiMode
              ? '口播稿用于配音和字幕。请为每镜描述主体、动作与镜头变化，视频模型会据此生成动态画面。'
              : '口播稿用于配音和字幕，画面文案会显示在镜头中。画面优先采用修订封面，再依次使用正文配图；无配图时使用文字卡片。'}
          </p>
          <p className="form-note">
            可逐镜试听或重新配音。生成整片时会复用口播稿和音色未改动的音频。
          </p>
          <div className="douyin-speech">
            <span>
              {project.speechModel
                ? `配音模型 ${project.speechModel.model} · 音色 ${project.speechModel.voice}`
                : '当前使用内置配音'}
            </span>
            <Button
              size="small"
              type="link"
              disabled={locked}
              onClick={() => onConfigureModels('speech')}
            >
              配置语音模型
            </Button>
          </div>
          {aiMode &&
            (project.videoModel ? (
              <p className="form-note">
                当前视频模型为 {project.videoModel.model}，每镜生成 5 秒的 720p
                竖屏片段。生成或重做镜头会将画面描述提交给服务商，可能按镜头计费。制作整片时会复用已就绪的片段。
              </p>
            ) : (
              <Alert
                type="info"
                message="生成动态镜头需要配置有调用权限的视频模型和服务商 API Key。"
                action={
                  <Button size="small" onClick={() => onConfigureModels('video')}>
                    前往模型配置
                  </Button>
                }
              />
            ))}
          <div className="form-field">
            <label htmlFor="douyin-title">视频标题</label>
            <Input
              id="douyin-title"
              value={script.title}
              maxLength={100}
              disabled={!editing || Boolean(action || loading)}
              onChange={(event) => change({ title: event.target.value })}
            />
          </div>
          {script.scenes.map((scene, index) => (
            <fieldset
              className="douyin-scene"
              key={scene.sceneId ?? index}
              disabled={!editing || Boolean(action || loading)}
            >
              <legend>分镜 {index + 1}</legend>
              <div className="form-field">
                <label htmlFor={`douyin-voice-${index}`}>口播稿</label>
                <Input.TextArea
                  id={`douyin-voice-${index}`}
                  value={scene.narration}
                  maxLength={300}
                  rows={3}
                  onChange={(event) => updateScene(index, { narration: event.target.value })}
                />
              </div>
              <DouyinSceneNarration
                audio={matchingNarration(project, scene, index)}
                index={index}
                saveFirst={dirty}
                disabled={locked || !editing || !valid}
                submitting={action === `narration-${index}`}
                onGenerate={(regenerate) => void submit('narration', index, regenerate)}
              />
              <div className="form-field">
                <label htmlFor={`douyin-visual-${index}`}>画面文案</label>
                <Input.TextArea
                  id={`douyin-visual-${index}`}
                  value={scene.visual}
                  maxLength={160}
                  rows={2}
                  onChange={(event) => updateScene(index, { visual: event.target.value })}
                />
              </div>
              {aiMode && (
                <>
                  <div className="form-field">
                    <label htmlFor={`douyin-motion-${index}`}>画面描述（视频模型提示词）</label>
                    <Input.TextArea
                      id={`douyin-motion-${index}`}
                      rows={3}
                      maxLength={1600}
                      placeholder="例如：月亮位于画面中央，云层从右向左飘过，镜头缓慢推近。"
                      value={scene.motionPrompt ?? ''}
                      onChange={(event) =>
                        updateScene(index, { motionPrompt: event.target.value || undefined })
                      }
                    />
                  </div>
                  <DouyinMotionClip
                    clip={clips[index] ?? null}
                    index={index}
                    saveFirst={dirty}
                    disabled={
                      locked ||
                      !editing ||
                      !valid ||
                      !project.videoModel ||
                      !scene.motionPrompt?.trim()
                    }
                    submitting={action === `clip-${index}`}
                    onGenerate={(retry) => void submit('clip', index, retry)}
                  />
                </>
              )}
              {script.scenes.length > 1 && (
                <div>
                  <Button
                    size="small"
                    type="text"
                    aria-label={`移除分镜 ${index + 1}`}
                    onClick={() => change({ scenes: script.scenes.filter((_, i) => i !== index) })}
                  >
                    移除此镜
                  </Button>
                </div>
              )}
            </fieldset>
          ))}
          {editing && script.scenes.length < 12 && (
            <div>
              <Button
                size="small"
                disabled={locked}
                onClick={() =>
                  change({
                    scenes: [...script.scenes, { sceneId: requestId(), narration: '', visual: '' }],
                  })
                }
              >
                添加分镜
              </Button>
            </div>
          )}
          {editing && (
            <div className="heading-actions">
              <Button
                disabled={locked || !dirty || !valid}
                loading={action === 'save'}
                onClick={() => void submit('save')}
              >
                保存脚本
              </Button>
              <Button
                type="primary"
                disabled={locked || !valid || !canRender || Boolean(currentVideoReady)}
                loading={action === 'render'}
                onClick={() => void submit('render')}
              >
                {aiMode
                  ? dirty
                    ? '保存并生成 AI 动态视频'
                    : '生成 AI 动态视频'
                  : dirty
                    ? '保存并生成视频'
                    : project?.state === 'RENDER_FAILED'
                      ? '重新生成视频'
                      : '生成视频'}
              </Button>
            </div>
          )}
          {aiMode && missingPrompt && (
            <p className="form-note">为每个分镜补充画面描述后，即可制作 AI 动态视频。</p>
          )}
          {aiMode && invalidClips && (
            <p className="form-note">请先处理失败或结果待核对的镜头，片段就绪后即可制作整片。</p>
          )}
          {validation && !validation.success && (
            <p className="form-note">{validation.error.issues[0]?.message}</p>
          )}
          {dirty && <span role="status">脚本有未保存修改</span>}
        </>
      )}
      {notice && <span role="status">{notice}</span>}
    </div>
  );
}
