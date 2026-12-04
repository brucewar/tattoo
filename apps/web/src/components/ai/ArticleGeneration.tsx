import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from '@phosphor-icons/react';
import { Alert, Button, Input, Radio } from '../ui';
import type { Editor } from '@tiptap/react';
import type {
  AiGenerationInput,
  AiGenerationJob,
  AiGenerationKind,
  AiGenerationResult,
  AiModels,
  ArticleInput,
  DocumentNode,
} from '@tattoo/contracts';
import { aiGenerationInput } from '@tattoo/contracts';
import { api, ApiError, errorMessage, jsonRequest, requestId } from '../../api';
import { SourcePicker } from '../sources/SourcePicker';
import {
  GenerationProgress,
  GenerationResult,
  generationPending,
  useGenerationJob,
} from './Generation';

type CreationKind = Extract<AiGenerationKind, 'ARTICLE' | 'REWRITE' | 'COVER' | 'ILLUSTRATION'>;
type RewriteScope = 'document' | 'selection';
type AdoptionContext = {
  fingerprint: string;
  document: string;
  coverId: string | null;
  scope: RewriteScope;
  from: number;
  to: number;
  selectionTrusted: boolean;
};
type StoredTask = { id: string; scope: RewriteScope };
type PendingTask = { input: AiGenerationInput; scope: RewriteScope };
type SelectionSnapshot = { from: number; to: number; document: string; text: string };

const labels: Record<CreationKind, string> = {
  ARTICLE: 'AI 写文章',
  REWRITE: 'AI 改写',
  COVER: '生成封面',
  ILLUSTRATION: '生成插图',
};

const rewritePresets = [
  {
    label: '小红书笔记',
    prompt:
      '改写成小红书笔记。用一两句点出读者关心的问题，再用短段落分享原文中具体的做法、体验或注意事项。保留事实和数据，只使用原文提供的经历。',
  },
  {
    label: '知乎长文',
    prompt:
      '改写成知乎长文。开头直接回答原文要解决的问题，分段展开理由和已有例证，再说明结论的适用条件。保留事实、数据及来源。',
  },
];

function readTask(key: string): StoredTask | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (!value || typeof value !== 'object') return null;
    const item = value as Record<string, unknown>;
    return typeof item.id === 'string' && (item.scope === 'selection' || item.scope === 'document')
      ? { id: item.id, scope: item.scope }
      : null;
  } catch {
    return null;
  }
}

function readPendingTask(key: string, kind: CreationKind): PendingTask | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (!value || typeof value !== 'object') return null;
    const stored = value as Record<string, unknown>;
    const input = aiGenerationInput.safeParse(stored.input);
    if (
      !input.success ||
      input.data.kind !== kind ||
      !['document', 'selection'].includes(String(stored.scope))
    )
      return null;
    return { input: input.data, scope: stored.scope as RewriteScope };
  } catch {
    return null;
  }
}

function hasDocumentContent(node: DocumentNode): boolean {
  if (node.type === 'text') return Boolean(node.text?.trim());
  if (node.type !== 'doc' && node.type !== 'paragraph') return true;
  return (node.content ?? []).some(hasDocumentContent);
}

function articleContentFingerprint(draft: ArticleInput, document: DocumentNode) {
  return JSON.stringify({ title: draft.title, digest: draft.digest, document });
}

type GenerationProps = {
  articleId: string | null;
  draft: ArticleInput;
  editor: Editor | null;
  disabled: boolean;
  onAdoptArticle: (result: Extract<AiGenerationResult, { type: 'article' }>) => void;
  onAdoptCover: (assetId: string) => void;
  onNotice: (text: string) => void;
  onConfigureModels: (capability: 'text' | 'image') => void;
};

export function ArticleGeneration({
  children,
  hidden = false,
  onDirtyChange,
  ...props
}: GenerationProps & {
  children: ReactNode;
  hidden?: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [kind, setKind] = useState<CreationKind | null>(null);
  const [activations, setActivations] = useState<Partial<Record<CreationKind, SelectionSnapshot>>>(
    {},
  );
  const [dirtyModes, setDirtyModes] = useState<Partial<Record<CreationKind, boolean>>>({});
  const panel = useRef<HTMLDivElement>(null);
  const open = Boolean(kind) && !hidden;
  const reportDirty = useCallback((mode: CreationKind, value: boolean) => {
    setDirtyModes((current) => (current[mode] === value ? current : { ...current, [mode]: value }));
  }, []);
  const dirty = Object.values(dirtyModes).some(Boolean);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const focusBody = () => {
    props.editor?.chain().focus().scrollIntoView().run();
  };
  const focusAssistant = () => {
    if (panel.current) panel.current.scrollTop = 0;
    panel.current?.focus();
    panel.current?.scrollIntoView({ block: 'start', behavior: 'auto' });
  };
  function start(value: CreationKind) {
    if (props.disabled || !props.editor) return;
    const { from, to } = props.editor.state.selection;
    const snapshot = {
      from,
      to,
      document: JSON.stringify(props.editor.getJSON()),
      text: props.editor.state.doc.textBetween(from, to, '\n'),
    };
    setActivations((current) => ({ ...current, [value]: snapshot }));
    setKind(value);
    requestAnimationFrame(focusAssistant);
  }

  return (
    <>
      <div className="ai-editor-actions" aria-label="AI 创作" hidden={hidden}>
        {(['ARTICLE', 'REWRITE', 'COVER', 'ILLUSTRATION'] as const).map((value) => (
          <Button
            key={value}
            aria-label={labels[value]}
            aria-controls="article-ai-panel"
            aria-expanded={open && kind === value}
            onClick={() => start(value)}
            disabled={props.disabled || !props.editor}
          >
            {labels[value]}
          </Button>
        ))}
        {open && (
          <Button type="text" size="small" onClick={focusAssistant}>
            跳转助手
          </Button>
        )}
      </div>
      <div className={`article-assistant-layout${open ? ' has-assistant' : ''}`}>
        <div className="article-editor-column">{children}</div>
        <div
          id="article-ai-panel"
          ref={panel}
          className="article-ai-panel surface"
          role="group"
          aria-label="AI 创作助手"
          tabIndex={-1}
          hidden={!open}
        >
          {(Object.keys(labels) as CreationKind[]).map((value) =>
            activations[value] ? (
              <GenerationMode
                key={value}
                {...props}
                kind={value}
                activation={activations[value]!}
                visible={open && kind === value}
                onReturnToBody={focusBody}
                onDirtyChange={reportDirty}
                onClose={() => {
                  setKind(null);
                  focusBody();
                }}
              />
            ) : null,
          )}
        </div>
      </div>
    </>
  );
}

function GenerationMode({
  kind,
  activation,
  visible,
  articleId,
  draft,
  editor,
  disabled,
  onDirtyChange,
  onClose,
  onReturnToBody,
  onAdoptArticle,
  onAdoptCover,
  onNotice,
  onConfigureModels,
}: GenerationProps & {
  kind: CreationKind;
  activation: SelectionSnapshot;
  visible: boolean;
  onDirtyChange: (kind: CreationKind, dirty: boolean) => void;
  onClose: () => void;
  onReturnToBody: () => void;
}) {
  const storageKey = `tattoo:ai:${articleId ?? 'new'}:${kind}`;
  const latestStorageKey = useRef(storageKey);
  latestStorageKey.current = storageKey;
  const [restored] = useState(() => ({
    pending: readPendingTask(`${storageKey}:pending`, kind),
    task: readTask(storageKey),
  }));
  const [prompt, setPrompt] = useState(
    restored.pending?.input.prompt ?? (kind === 'ARTICLE' ? draft.title : ''),
  );
  const [references, setReferences] = useState(
    kind === 'ARTICLE' ? (restored.pending?.input.sourceText ?? '') : '',
  );
  const [sourceIds, setSourceIds] = useState<string[]>(restored.pending?.input.sourceIds ?? []);
  const [scope, setScope] = useState<RewriteScope>(
    restored.pending?.scope ?? (activation.text.trim() ? 'selection' : 'document'),
  );
  const [selectedText, setSelectedText] = useState(
    restored.pending?.scope === 'selection'
      ? (restored.pending.input.sourceText ?? '')
      : activation.text,
  );
  const [inputDirty, setInputDirty] = useState(false);
  const [jobScope, setJobScope] = useState<RewriteScope>(restored.task?.scope ?? 'document');
  const [models, setModels] = useState<AiModels | null>(null);
  const [modelsError, setModelsError] = useState('');
  const [modelsLoading, setModelsLoading] = useState(false);
  const [reloadModels, setReloadModels] = useState(0);
  const [jobId, setJobId] = useState<string | null>(restored.task?.id ?? null);
  const [pending, setPending] = useState(false);
  const [checkingTask, setCheckingTask] = useState(false);
  const [unresolved, setUnresolved] = useState(Boolean(restored.pending));
  const [error, setError] = useState('');
  const [adopted, setAdopted] = useState(false);
  const submitting = useRef(false);
  const request = useRef<{ input: AiGenerationInput; context: AdoptionContext } | null>(
    restored.pending
      ? {
          input: restored.pending.input,
          context: {
            fingerprint: '',
            document: '',
            coverId: null,
            scope: restored.pending.scope,
            from: 0,
            to: 0,
            selectionTrusted: false,
          },
        }
      : null,
  );
  const contexts = useRef(new Map<string, AdoptionContext>());
  const selectionAtOpen = useRef(activation);
  const mounted = useRef(true);
  const previousArticle = useRef(articleId);
  const { job, error: jobError, loading: jobLoading, refresh } = useGenerationJob(jobId);
  const active = pending || unresolved || Boolean(job && generationPending(job));
  const image = kind === 'COVER' || kind === 'ILLUSTRATION';
  const configured = models && Boolean(image ? models.image : models.text);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const previous = previousArticle.current;
    previousArticle.current = articleId;
    if (previous !== null || !articleId) return;
    // Saving a new article assigns its ID; keep its original request nonce unchanged.
    for (const value of Object.keys(labels) as CreationKind[]) {
      for (const suffix of ['', ':pending']) {
        const oldKey = `tattoo:ai:new:${value}${suffix}`;
        const newKey = `tattoo:ai:${articleId}:${value}${suffix}`;
        try {
          const stored = sessionStorage.getItem(oldKey);
          if (stored && !sessionStorage.getItem(newKey)) {
            sessionStorage.setItem(newKey, stored);
            sessionStorage.removeItem(oldKey);
          }
        } catch {
          /* The original entry remains usable until the next reload. */
        }
      }
    }
  }, [articleId]);
  useEffect(() => {
    onDirtyChange(kind, inputDirty || pending || unresolved);
    return () => onDirtyChange(kind, false);
  }, [kind, inputDirty, pending, unresolved, onDirtyChange]);
  useEffect(() => {
    if (active || !activation.text.trim()) return;
    selectionAtOpen.current = activation;
    setSelectedText(activation.text);
    setScope('selection');
    // This snapshot is for the next request. Existing candidates retain their own context.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activation]);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    setModelsLoading(true);
    setModelsError('');
    api<AiModels>('/ai/models', { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setModels(result);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setModelsError(errorMessage(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setModelsLoading(false);
      });
    return () => controller.abort();
  }, [visible, reloadModels]);

  async function generate() {
    if (
      !editor ||
      disabled ||
      pending ||
      checkingTask ||
      submitting.current ||
      (job && generationPending(job)) ||
      (!unresolved && jobId && !job)
    )
      return;
    setError('');
    let current = request.current;
    if (!current) {
      if (!configured) return;
      if (!prompt.trim()) {
        setError('请填写生成要求。');
        return;
      }
      const selection =
        kind === 'ILLUSTRATION'
          ? {
              from: editor.state.selection.from,
              to: editor.state.selection.to,
              document: JSON.stringify(editor.getJSON()),
            }
          : selectionAtOpen.current;
      if (
        kind === 'REWRITE' &&
        scope === 'selection' &&
        (selection.document !== JSON.stringify(editor.getJSON()) ||
          selectionAtOpen.current.text !== selectedText)
      ) {
        setError('选中的原文已变化，请在正文重新选择并更新选中文字，再开始生成。');
        return;
      }
      const sourceText =
        kind === 'ARTICLE'
          ? references
          : kind === 'REWRITE'
            ? scope === 'selection'
              ? selectedText
              : editor.getText({ blockSeparator: '\n' })
            : editor.getText({ blockSeparator: '\n' });
      if (kind === 'REWRITE' && !sourceText.trim()) {
        setError('当前没有可改写的文字，请先输入正文或选择一段文字。');
        return;
      }
      if (sourceText.length > 80000) {
        setError('参考或原文超过 80000 个字符，请缩短后再生成。');
        return;
      }
      current = {
        input: {
          requestKey: requestId(),
          kind,
          prompt: prompt.trim(),
          ...(sourceText ? { sourceText } : {}),
          ...(kind === 'ARTICLE' && sourceIds.length ? { sourceIds } : {}),
          ...(articleId ? { articleId } : {}),
        },
        context: {
          fingerprint: articleContentFingerprint(draft, editor.getJSON() as DocumentNode),
          coverId: draft.coverId,
          document:
            kind === 'REWRITE' && scope === 'selection'
              ? selection.document
              : JSON.stringify(editor.getJSON()),
          scope,
          from: selection.from,
          to: selection.to,
          selectionTrusted: true,
        },
      };
      request.current = current;
    }
    try {
      sessionStorage.setItem(
        `${storageKey}:pending`,
        JSON.stringify({
          input: current.input,
          scope: current.context.scope,
        }),
      );
    } catch {
      if (!unresolved) {
        request.current = null;
      }
      setError('浏览器无法保存待确认请求，请允许此页面使用会话存储后重试。本次未调用模型。');
      return;
    }
    submitting.current = true;
    setPending(true);
    setUnresolved(true);
    try {
      const result = await api<AiGenerationJob>('/ai/jobs', {
        method: 'POST',
        ...jsonRequest(current.input),
      });
      if (!mounted.current) return;
      contexts.current.set(result.id, current.context);
      setJobScope(current.context.scope);
      setJobId(result.id);
      setAdopted(false);
      try {
        sessionStorage.setItem(
          latestStorageKey.current,
          JSON.stringify({ id: result.id, scope: current.context.scope }),
        );
        sessionStorage.removeItem(`${latestStorageKey.current}:pending`);
      } catch {
        /* Recent tasks remain available in task records. */
      }
      request.current = null;
      setUnresolved(false);
      setInputDirty(false);
    } catch (failure) {
      if (!mounted.current) return;
      setError(errorMessage(failure));
      if (
        failure instanceof ApiError &&
        failure.status >= 400 &&
        failure.status < 500 &&
        failure.status !== 401
      ) {
        request.current = null;
        try {
          sessionStorage.removeItem(`${latestStorageKey.current}:pending`);
        } catch {
          /* Retrying the stored nonce remains safe. */
        }
        setUnresolved(false);
      }
    } finally {
      submitting.current = false;
      if (mounted.current) setPending(false);
    }
  }

  async function clearMissingTask() {
    if (disabled || !jobId || job || pending || unresolved || request.current || checkingTask)
      return;
    setCheckingTask(true);
    setError('');
    try {
      await api<AiGenerationJob>(`/ai/jobs/${jobId}`);
      if (!mounted.current) return;
      refresh();
      onNotice('任务仍可读取，已重新刷新。');
    } catch (failure) {
      if (!mounted.current) return;
      if (!(failure instanceof ApiError) || failure.status !== 404) {
        setError(`无法确认任务已失效，已保留当前关联。${errorMessage(failure)}`);
        return;
      }
      try {
        sessionStorage.removeItem(latestStorageKey.current);
      } catch {
        setError('浏览器无法清除失效任务关联，请允许此页面使用会话存储后重试。');
        return;
      }
      contexts.current.delete(jobId);
      setJobId(null);
      setAdopted(false);
      onNotice('失效任务关联已清除，生成要求仍保留。点击“开始生成”才会调用模型。');
    } finally {
      if (mounted.current) setCheckingTask(false);
    }
  }

  function adopt() {
    if (
      !editor ||
      disabled ||
      !job?.result ||
      adopted ||
      pending ||
      unresolved ||
      job.state !== 'SUCCEEDED'
    )
      return;
    setError('');
    const result = job.result;
    const context = contexts.current.get(job.id);
    if (result.type === 'article') {
      if (!context?.fingerprint || !context.document) {
        setError(
          '无法确认这份候选生成时的文章快照。请复制候选内容手动采用，或根据当前文章重新生成。',
        );
        return;
      }
      const hasContent = Boolean(
        draft.title.trim() ||
        draft.digest.trim() ||
        hasDocumentContent(editor.getJSON() as DocumentNode),
      );
      const changed =
        context.fingerprint !== articleContentFingerprint(draft, editor.getJSON() as DocumentNode);
      if (changed) {
        setError(
          '生成期间文章内容已变化。为保留你的编辑，请复制候选内容手动采用，或根据当前文章重新生成。',
        );
        return;
      }
      if (
        hasContent &&
        !window.confirm(
          '采用这篇 AI 文章将替换当前标题、摘要和正文。当前内容可以先复制保留；采用后仍需点击保存文章。确定采用吗？',
        )
      )
        return;
      onAdoptArticle(result);
    } else if (result.type === 'text') {
      if (jobScope === 'selection') {
        if (!context?.selectionTrusted || context.document !== JSON.stringify(editor.getJSON())) {
          setError(
            '原选中文字已变化，或页面重新打开后无法确认原位置。请复制候选文字手动采用，或重新选择原文生成。',
          );
          return;
        }
        const nodes: DocumentNode[] = result.text
          .split(/\n{2,}/)
          .filter(Boolean)
          .map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
        editor.chain().focus().insertContentAt({ from: context.from, to: context.to }, nodes).run();
      } else {
        if (!context || context.document !== JSON.stringify(editor.getJSON())) {
          setError(
            '生成期间正文已变化，或页面重新打开后无法确认原文。请复制候选文字手动采用，或根据当前正文重新生成。',
          );
          return;
        }
        if (
          !window.confirm(
            '采用改写将替换当前正文，包括正文图片和排版；标题、摘要与封面保持不变。采用后仍需保存文章。确定采用吗？',
          )
        )
          return;
        const nodes: DocumentNode[] = result.text
          .split(/\n{2,}/)
          .filter(Boolean)
          .map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
        editor.commands.setContent({
          type: 'doc',
          content: nodes.length ? nodes : [{ type: 'paragraph' }],
        });
      }
    } else if (job.kind === 'COVER') {
      if (!context?.fingerprint || !context.document) {
        setError('无法确认这份候选生成时的封面快照。请保留当前封面，或重新生成后再采用。');
        return;
      }
      if (context.coverId !== draft.coverId) {
        setError('生成期间文章封面已变化。请保留当前封面，或重新生成后再采用。');
        return;
      }
      if (
        draft.coverId &&
        !window.confirm('将这张候选图片设为文章封面？保存后成为新修订，历史修订中的图片会保留。')
      )
        return;
      onAdoptCover(result.asset.id);
    } else {
      if (!context?.selectionTrusted || context.document !== JSON.stringify(editor.getJSON())) {
        setError(
          '原插图位置已变化，或页面重新打开后无法确认原位置。请根据当前正文重新生成，或下载候选图片后手动插入。',
        );
        return;
      }
      editor
        .chain()
        .focus()
        .insertContentAt(context.to, {
          type: 'image',
          attrs: { assetId: result.asset.id, alt: 'AI 生成插图' },
        })
        .run();
    }
    setAdopted(true);
    onClose();
    onNotice('AI 候选已采用到当前编辑内容，请检查后保存文章。');
  }

  return (
    <aside className="article-ai-mode" aria-label={labels[kind]} hidden={!visible}>
      <div className="article-ai-heading">
        <div>
          <span className="secondary">创作助手</span>
          <h2>{labels[kind]}</h2>
        </div>
        <div className="article-ai-panel-actions">
          <Button type="text" size="small" onClick={onReturnToBody}>
            返回正文
          </Button>
          <Button type="text" size="small" aria-label="收起 AI 助手" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="article-ai-content">
        <p className="secondary">
          生成会调用你配置的模型，可能产生费用。你可以同时编辑正文；候选需明确采用后再保存文章。
        </p>
        {modelsError && (
          <Alert
            type="error"
            showIcon
            message={modelsError}
            action={
              <Button size="small" onClick={() => setReloadModels((value) => value + 1)}>
                重新读取配置
              </Button>
            }
          />
        )}
        {!modelsLoading && models && !configured && (
          <Alert
            type="info"
            showIcon
            message={image ? '尚未配置图片模型' : '尚未配置文本模型'}
            action={
              <Button size="small" onClick={() => onConfigureModels(image ? 'image' : 'text')}>
                前往模型配置
              </Button>
            }
          />
        )}
        {kind === 'REWRITE' && (
          <div className="ai-input-field">
            <span className="field-label">改写范围</span>
            <Radio.Group
              value={scope}
              onChange={(event) => {
                setScope(event.target.value as RewriteScope);
                setInputDirty(true);
              }}
              disabled={active || disabled}
              aria-label="改写范围"
            >
              <Radio value="document">整篇正文</Radio>
              <Radio value="selection" disabled={!selectedText.trim()}>
                选中文字
              </Radio>
            </Radio.Group>
            {scope === 'selection' && (
              <>
                <Input.TextArea
                  aria-label="选中的原文"
                  value={selectedText}
                  readOnly
                  autoSize={{ minRows: 2, maxRows: 6 }}
                />
                <Button
                  size="small"
                  disabled={active || disabled}
                  onClick={() => {
                    if (!editor) return;
                    const { from, to } = editor.state.selection;
                    const text = editor.state.doc.textBetween(from, to, '\n');
                    if (!text.trim()) {
                      setError('请先在正文选中需要改写的文字，再更新选中文字。');
                      return;
                    }
                    selectionAtOpen.current = {
                      from,
                      to,
                      text,
                      document: JSON.stringify(editor.getJSON()),
                    };
                    setSelectedText(text);
                    setInputDirty(true);
                    setError('');
                  }}
                >
                  更新选中文字
                </Button>
              </>
            )}
          </div>
        )}
        <div className="ai-input-field">
          <label htmlFor={`ai-generation-prompt-${kind}`}>
            {kind === 'ARTICLE' ? '主题与写作要求' : kind === 'REWRITE' ? '改写要求' : '图片要求'}
          </label>
          {kind === 'REWRITE' && (
            <div className="heading-actions" role="group" aria-label="平台改写要求">
              {rewritePresets.map((preset) => (
                <Button
                  key={preset.label}
                  size="small"
                  disabled={active || disabled}
                  aria-pressed={prompt.split('\n').includes(preset.prompt)}
                  onClick={() => {
                    const custom = prompt
                      .split('\n')
                      .filter((line) => !rewritePresets.some((item) => item.prompt === line))
                      .join('\n');
                    const next = custom ? `${custom}\n${preset.prompt}` : preset.prompt;
                    if (next.length > 6000) {
                      setError('加入平台要求后超过 6000 个字符，请先缩短改写要求。');
                      return;
                    }
                    setError('');
                    setPrompt(next);
                    setInputDirty(true);
                  }}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
          )}
          <Input.TextArea
            id={`ai-generation-prompt-${kind}`}
            value={prompt}
            onChange={(event) => {
              setPrompt(event.target.value);
              setInputDirty(true);
            }}
            rows={3}
            maxLength={6000}
            disabled={active || disabled}
            placeholder={
              image ? '描述画面、风格、构图和需要避免的元素' : '描述主题、读者、语气和篇幅等要求'
            }
          />
        </div>
        {kind === 'ARTICLE' && (
          <SourcePicker
            value={sourceIds}
            onChange={(ids) => {
              setSourceIds(ids);
              setInputDirty(true);
            }}
            disabled={active || disabled}
          />
        )}
        {kind === 'ARTICLE' && (
          <div className="ai-input-field">
            <label htmlFor={`ai-generation-references-${kind}`}>参考资料（可选）</label>
            <Input.TextArea
              id={`ai-generation-references-${kind}`}
              value={references}
              onChange={(event) => {
                setReferences(event.target.value);
                setInputDirty(true);
              }}
              rows={3}
              maxLength={80000}
              disabled={active || disabled}
              placeholder="粘贴本次创作希望参考的内容"
            />
          </div>
        )}
        {error && <Alert type="error" showIcon message={error} />}
        {unresolved && !pending && (
          <p className="form-note">
            请求结果尚未取回。再次点击只获取同一请求的任务，不会发起新一轮生成；也可在任务记录查看。
          </p>
        )}
        {jobError && (
          <Alert
            type="error"
            showIcon
            message={jobError}
            action={
              <Button size="small" onClick={refresh}>
                重新读取任务
              </Button>
            }
          />
        )}
        {jobError && jobId && !job && !pending && !unresolved && (
          <div className="ai-input-field">
            <p className="form-note">
              若任务已过期或删除，可检查并清除本地关联。只有确认任务不存在才会清除，不会调用模型。
            </p>
            <Button
              size="small"
              onClick={() => void clearMissingTask()}
              loading={checkingTask}
              disabled={disabled || checkingTask}
            >
              检查并清除失效任务
            </Button>
          </div>
        )}
        {job && <GenerationProgress job={job} />}
        {job?.result && (
          <div className="ai-candidate" aria-label="本次生成候选">
            <p className="secondary">生成要求：{job.prompt}</p>
            {job.kind === 'REWRITE' && (
              <p className="form-note">
                本次候选适用范围：{jobScope === 'selection' ? '先前选中的文字' : '整篇正文'}
                。上方改写范围用于下一次生成。
              </p>
            )}
            <GenerationResult result={job.result} />
            {job.kind === 'REWRITE' &&
              jobScope === 'selection' &&
              !contexts.current.get(job.id)?.selectionTrusted && (
                <p className="form-note">
                  这是先前选中文字的改写结果。当前无法确认原位置，请复制文字手动采用。
                </p>
              )}
          </div>
        )}
        <div className="ai-generation-footer">
          <Button onClick={onClose}>关闭</Button>
          <Button
            aria-label={unresolved ? '获取本次生成任务' : job ? '重新生成' : '开始生成'}
            onClick={() => void generate()}
            loading={pending}
            disabled={
              disabled ||
              checkingTask ||
              Boolean(job && generationPending(job)) ||
              modelsLoading ||
              (!configured && !unresolved) ||
              (!unresolved && Boolean(jobId && !job)) ||
              jobLoading
            }
          >
            {unresolved ? '获取本次生成任务' : job ? '重新生成' : '开始生成'}
          </Button>
          {job?.result && (
            <Button
              type="primary"
              aria-label="采用生成结果"
              onClick={adopt}
              disabled={disabled || adopted || active || job.state !== 'SUCCEEDED'}
            >
              采用生成结果
            </Button>
          )}
        </div>
      </div>
    </aside>
  );
}
