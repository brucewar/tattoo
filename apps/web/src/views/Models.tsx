import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, Input, InputNumber, Select, Spin, Tag } from '../components/ui';
import type {
  AiCapability,
  AiGenerationJob,
  AiModelConfig,
  AiModelInput,
  AiModels,
} from '@tattoo/contracts';
import { api, ApiError, errorMessage, jsonRequest, requestId } from '../api';
import { generationPending, useGenerationJob } from '../components/ai/Generation';
import { isDemo } from '../demo/mode';

const arkBaseUrl = 'https://ark.cn-beijing.volces.com/api/v3';
const modelTitles: Record<AiCapability, string> = {
  text: '文本模型',
  image: '图片模型',
  video: '视频模型',
};

const validationStorageKey = (capability: AiCapability) =>
  `tattoo:ai:validation:${capability}:pending`;
const validationStates = {
  QUEUED: { label: '等待验证', color: 'default' },
  RUNNING: { label: '验证中', color: 'processing' },
  SUCCEEDED: { label: '验证通过', color: 'success' },
  FAILED: { label: '验证失败', color: 'error' },
  UNCERTAIN: { label: '结果待确认', color: 'warning' },
} as const;

type ModelFormValues = Omit<AiModelInput, 'anthropicMaxTokens'> & {
  anthropicMaxTokens: number | null;
};
type ModelField = 'baseUrl' | 'model' | 'anthropicMaxTokens';

function readValidationRequest(capability: AiCapability): string | null {
  try {
    const value = sessionStorage.getItem(validationStorageKey(capability));
    return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
      ? value
      : null;
  } catch {
    return null;
  }
}

function ModelEditor({
  capability,
  config,
  onSaved,
  onDirty,
  onValidated,
  onInspect,
}: {
  capability: AiCapability;
  config: AiModelConfig | null;
  onSaved: (value: AiModelConfig | null) => void;
  onDirty: (changed: boolean) => void;
  onValidated: () => void;
  onInspect?: (id: string) => void;
}) {
  const video = capability === 'video';
  const image = capability === 'image';
  const [values, setValues] = useState<ModelFormValues>({
    protocol: video
      ? 'ark-video'
      : image
        ? 'images-generations'
        : (config?.protocol ?? 'chat-completions'),
    anthropicMaxTokens: config?.anthropicMaxTokens ?? 4096,
    baseUrl: config?.baseUrl ?? (video ? arkBaseUrl : ''),
    model: config?.model ?? '',
    apiKey: '',
    clearApiKey: false,
    imageSize: config?.imageSize ?? '',
    imageResponseFormat: config?.imageResponseFormat ?? 'auto',
  });
  const clearKey = values.clearApiKey;
  const [pending, setPending] = useState(false);
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ModelField, string>>>({});
  const [notice, setNotice] = useState('');
  const verificationRequest = useRef<string | null>(
    video ? null : readValidationRequest(capability),
  );
  const [unresolvedValidation, setUnresolvedValidation] = useState(
    Boolean(verificationRequest.current),
  );
  const [jobId, setJobId] = useState<string | null>(() =>
    !verificationRequest.current &&
    config?.lastValidation &&
    generationPending(config.lastValidation)
      ? config.lastValidation.jobId
      : null,
  );
  const lastCompleted = useRef<string | null>(null);
  const submitting = useRef(false);
  const { job, error: jobError, loading: jobLoading, refresh } = useGenerationJob(jobId);
  const protocol = values.protocol;
  const anthropic = capability === 'text' && protocol === 'anthropic-messages';
  const endpoint = video
    ? '/contents/generations/tasks'
    : image
      ? '/images/generations'
      : protocol === 'responses'
        ? '/responses'
        : anthropic
          ? '/messages'
          : '/chat/completions';
  const title = modelTitles[capability];
  const checking = Boolean(job && generationPending(job));
  const waitingForJob = Boolean(jobId && !job);
  const fieldsDisabled =
    pending || checking || waitingForJob || unresolvedValidation || (video && isDemo);
  const fieldId = (field: string) => `model-${capability}-${field}`;
  function change(patch: Partial<ModelFormValues>) {
    setValues((current) => ({ ...current, ...patch }));
    setFieldErrors((current) => {
      const next = { ...current };
      for (const field of ['baseUrl', 'model', 'anthropicMaxTokens'] as const)
        if (field in patch) delete next[field];
      return next;
    });
    setChanged(true);
    setNotice('');
    onDirty(true);
  }
  function invalid(field: ModelField, message: string) {
    setError('');
    setFieldErrors({ [field]: message });
    const suffix = { baseUrl: 'base-url', model: 'name', anthropicMaxTokens: 'max-tokens' };
    requestAnimationFrame(() => document.getElementById(fieldId(suffix[field]))?.focus());
  }
  useEffect(() => {
    if (!job || generationPending(job) || lastCompleted.current === job.id) return;
    lastCompleted.current = job.id;
    onValidated();
  }, [job, onValidated]);
  async function save(values: ModelFormValues) {
    if (submitting.current || fieldsDisabled) return;
    if (!values.baseUrl.trim() || !values.model.trim()) {
      invalid(
        !values.baseUrl.trim() ? 'baseUrl' : 'model',
        !values.baseUrl.trim() ? '请输入服务地址' : '请输入模型名称',
      );
      return;
    }
    if (
      anthropic &&
      (values.anthropicMaxTokens === null ||
        !Number.isInteger(values.anthropicMaxTokens) ||
        values.anthropicMaxTokens < 1 ||
        values.anthropicMaxTokens > 128000)
    ) {
      invalid('anthropicMaxTokens', '请输入 1 至 128000 的整数');
      return;
    }
    setFieldErrors({});
    submitting.current = true;
    setPending(true);
    setError('');
    setNotice('');
    try {
      const result = await api<AiModelConfig>(`/ai/models/${capability}`, {
        method: 'PUT',
        ...jsonRequest({
          ...values,
          protocol: values.protocol,
          anthropicMaxTokens:
            values.protocol === 'anthropic-messages' ? values.anthropicMaxTokens : 4096,
          apiKey: values.apiKey?.trim() || undefined,
        }),
      });
      onDirty(false);
      setChanged(false);
      onSaved(result);
      setNotice(
        video ? '视频模型配置已保存。' : '配置已保存。请执行实际生成验证，确认这项能力可用。',
      );
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  async function removeVideoModel() {
    if (!video || !config || submitting.current || fieldsDisabled) return;
    if (!window.confirm('移除视频模型及其已保存的 API Key？后续生成动态镜头需要重新配置。')) return;
    submitting.current = true;
    setPending(true);
    setError('');
    try {
      await api<null>('/ai/models/video', { method: 'DELETE' });
      onDirty(false);
      onSaved(null);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  async function verify() {
    if (video || !config || changed || pending || submitting.current || checking || waitingForJob)
      return;
    const requestKey = verificationRequest.current ?? requestId();
    try {
      sessionStorage.setItem(validationStorageKey(capability), requestKey);
    } catch {
      setError('浏览器无法保存待确认请求，请允许此页面使用会话存储后重试。本次未调用模型。');
      return;
    }
    verificationRequest.current = requestKey;
    submitting.current = true;
    setPending(true);
    setUnresolvedValidation(true);
    setError('');
    setNotice('');
    try {
      const result = await api<AiGenerationJob>('/ai/jobs', {
        method: 'POST',
        ...jsonRequest({
          requestKey: verificationRequest.current,
          kind: image ? 'TEST_IMAGE' : 'TEST_TEXT',
          prompt: '',
        }),
      });
      setJobId(result.id);
      try {
        sessionStorage.removeItem(validationStorageKey(capability));
      } catch {
        /* The stored nonce can safely retrieve this job after reload. */
      }
      verificationRequest.current = null;
      setUnresolvedValidation(false);
      onValidated();
    } catch (failure) {
      setError(errorMessage(failure));
      if (failure instanceof ApiError && failure.status >= 400 && failure.status < 500) {
        verificationRequest.current = null;
        setUnresolvedValidation(false);
        try {
          sessionStorage.removeItem(validationStorageKey(capability));
        } catch {
          /* The rejected nonce cannot cause an extra model call. */
        }
      }
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  const validation = config?.lastValidation;
  const validationState = (job ?? validation)?.state;
  return (
    <section className="surface model-settings" aria-label={title}>
      <div className="model-heading">
        <div>
          <h2>{title}</h2>
          <p className="secondary">
            {video
              ? '使用火山方舟 Seedance 根据分镜描述生成动态画面。'
              : image
                ? '用于封面和正文插图。'
                : '用于文章生成、内容改写和视频分镜。'}
          </p>
        </div>
        <Tag color={!changed && validation?.state === 'SUCCEEDED' ? 'success' : 'default'}>
          {changed
            ? '待保存'
            : validation?.state === 'SUCCEEDED'
              ? '生成验证通过'
              : config
                ? '已保存'
                : '未配置'}
        </Tag>
      </div>
      {error && <Alert type="error" showIcon message={error} />}
      {notice && <Alert type="success" showIcon message={notice} />}
      <form
        className="workspace-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save(values);
        }}
      >
        <fieldset className="form-fields" disabled={fieldsDisabled}>
          {capability === 'text' && (
            <div className="form-field">
              <label htmlFor={fieldId('protocol')}>接口协议</label>
              <Select
                id={fieldId('protocol')}
                value={values.protocol}
                disabled={fieldsDisabled}
                onChange={(value) => {
                  if (
                    value === 'chat-completions' ||
                    value === 'responses' ||
                    value === 'anthropic-messages'
                  )
                    change({ protocol: value });
                }}
                options={[
                  { label: 'Chat Completions', value: 'chat-completions' },
                  { label: 'Responses', value: 'responses' },
                  { label: 'Anthropic Messages', value: 'anthropic-messages' },
                ]}
              />
            </div>
          )}
          {video && (
            <div className="form-field">
              <label htmlFor={fieldId('protocol')}>接口协议</label>
              <Input id={fieldId('protocol')} value="火山方舟 · Seedance 视频生成" readOnly />
            </div>
          )}
          <div className="form-field">
            <label htmlFor={fieldId('base-url')}>服务地址</label>
            <Input
              id={fieldId('base-url')}
              type="url"
              required
              placeholder={video ? arkBaseUrl : 'https://api.example.com/v1'}
              autoComplete="off"
              maxLength={2000}
              value={values.baseUrl}
              aria-invalid={Boolean(fieldErrors.baseUrl) || undefined}
              aria-describedby={`${fieldId('base-url-help')}${fieldErrors.baseUrl ? ` ${fieldId('base-url-error')}` : ''}`}
              onChange={(event) => change({ baseUrl: event.target.value })}
            />
            {fieldErrors.baseUrl && (
              <p id={fieldId('base-url-error')} className="inline-error" role="alert">
                {fieldErrors.baseUrl}
              </p>
            )}
            <p id={fieldId('base-url-help')} className="form-note">
              填写 API 基础地址（含版本前缀），例如{' '}
              {video
                ? arkBaseUrl
                : anthropic
                  ? 'https://api.anthropic.com/v1'
                  : 'https://api.openai.com/v1'}
              。 本机服务可使用 HTTP 环回地址。
            </p>
            <p className="endpoint-preview" aria-live="polite">
              请求路径{' '}
              <code>{`${values.baseUrl.trim().replace(/\/+$/, '') || '基础地址'}${endpoint}`}</code>
            </p>
          </div>
          {anthropic && (
            <div className="form-field">
              <label htmlFor={fieldId('max-tokens')}>最大输出 tokens</label>
              <InputNumber
                id={fieldId('max-tokens')}
                required
                min={1}
                max={128000}
                step={1}
                precision={0}
                value={values.anthropicMaxTokens}
                aria-invalid={Boolean(fieldErrors.anthropicMaxTokens) || undefined}
                aria-describedby={`${fieldId('max-tokens-help')}${fieldErrors.anthropicMaxTokens ? ` ${fieldId('max-tokens-error')}` : ''}`}
                onChange={(value) => change({ anthropicMaxTokens: value })}
              />
              {fieldErrors.anthropicMaxTokens && (
                <p id={fieldId('max-tokens-error')} className="inline-error" role="alert">
                  {fieldErrors.anthropicMaxTokens}
                </p>
              )}
              <p id={fieldId('max-tokens-help')} className="form-note">
                请填写模型支持的输出上限；达到上限的截断结果不会作为候选采用。
              </p>
            </div>
          )}
          <div className="form-field">
            <label htmlFor={fieldId('name')}>
              {video ? '模型 ID 或推理接入点 ID' : '模型名称'}
            </label>
            <Input
              id={fieldId('name')}
              required
              placeholder={video ? '例如 doubao-seedance-2-0-260128' : '填写服务商支持的模型名称'}
              autoComplete="off"
              maxLength={200}
              value={values.model}
              aria-invalid={Boolean(fieldErrors.model) || undefined}
              aria-describedby={fieldErrors.model ? fieldId('name-error') : undefined}
              onChange={(event) => change({ model: event.target.value })}
            />
            {video && (
              <p className="form-note">
                从方舟控制台复制已开通、支持文生视频的 Seedance 模型 ID，或以 ep- 开头的推理接入点
                ID。
              </p>
            )}
            {fieldErrors.model && (
              <p id={fieldId('name-error')} className="inline-error" role="alert">
                {fieldErrors.model}
              </p>
            )}
          </div>
          <div className="form-field">
            <label htmlFor={fieldId('api-key')}>API Key</label>
            <Input.Password
              id={fieldId('api-key')}
              disabled={clearKey || fieldsDisabled}
              autoComplete="new-password"
              placeholder={
                config?.hasApiKey
                  ? '留空保留现有密钥'
                  : video
                    ? '请输入方舟 API Key'
                    : '请输入 API Key（如需要）'
              }
              maxLength={4096}
              value={values.apiKey ?? ''}
              aria-describedby={fieldId('api-key-help')}
              onChange={(event) => change({ apiKey: event.target.value })}
            />
            <p id={fieldId('api-key-help')} className="form-note">
              {video
                ? config?.hasApiKey
                  ? '已保存视频模型密钥。留空可继续使用原密钥。'
                  : '填写有权调用此模型的方舟 API Key，密钥由后端加密保存。'
                : config?.hasApiKey
                  ? '已保存密钥；留空保留现有密钥，或勾选下方选项明确清除。'
                  : '由后端加密保存；无需密钥的本机服务可以留空。'}
            </p>
          </div>
          {config?.hasApiKey && !video && (
            <Checkbox
              checked={clearKey}
              disabled={fieldsDisabled}
              onChange={(event) =>
                change({
                  clearApiKey: event.target.checked,
                  ...(event.target.checked ? { apiKey: '' } : {}),
                })
              }
            >
              清除已保存密钥（无密钥服务）
            </Checkbox>
          )}
          {image && (
            <>
              <div className="form-field">
                <label htmlFor={fieldId('image-size')}>图片尺寸（可选）</label>
                <Input
                  id={fieldId('image-size')}
                  placeholder="例如 1536x1024"
                  maxLength={30}
                  value={values.imageSize}
                  aria-describedby={fieldId('image-size-help')}
                  onChange={(event) => change({ imageSize: event.target.value })}
                />
                <p id={fieldId('image-size-help')} className="form-note">
                  留空使用服务默认尺寸；横版封面请填写模型支持的宽×高。
                </p>
              </div>
              <div className="form-field">
                <label htmlFor={fieldId('response-format')}>图片返回方式</label>
                <Select
                  id={fieldId('response-format')}
                  disabled={fieldsDisabled}
                  value={values.imageResponseFormat}
                  onChange={(value) => {
                    if (value === 'auto' || value === 'b64_json' || value === 'url')
                      change({ imageResponseFormat: value });
                  }}
                  options={[
                    { label: '服务默认（推荐）', value: 'auto' },
                    { label: 'Base64 图片', value: 'b64_json' },
                    { label: '图片链接', value: 'url' },
                  ]}
                />
              </div>
            </>
          )}
        </fieldset>
        <div className="model-actions">
          <Button
            htmlType="submit"
            type="primary"
            aria-label={`保存${title}配置`}
            loading={pending}
            disabled={fieldsDisabled}
          >
            保存配置
          </Button>
          {!video && (
            <Button
              onClick={() => void verify()}
              aria-label={
                unresolvedValidation ? `获取本次${image ? '图片' : '文本'}验证任务` : `验证${title}`
              }
              disabled={!config || changed || pending || checking || waitingForJob}
            >
              {unresolvedValidation ? '获取本次验证任务' : '实际生成验证'}
            </Button>
          )}
          {video && config && (
            <Button danger disabled={fieldsDisabled} onClick={() => void removeVideoModel()}>
              移除视频模型
            </Button>
          )}
        </div>
      </form>
      <p className="form-note">
        {video
          ? '保存配置后，在文章的「制作抖音视频」面板生成动态镜头。每次向方舟提交新镜头都可能产生费用。'
          : '验证会实际调用模型，可能产生服务费用。文本与图片需要分别验证，保存配置本身不代表生成成功。'}
      </p>
      {unresolvedValidation && !pending && (
        <p className="form-note">
          上次验证请求尚未确认。获取任务会复用同一请求，不会另起一轮生成。
        </p>
      )}
      {(job || validation || jobLoading || jobError) && (
        <section className="task-feedback" aria-label={`${title}验证状态`}>
          <div className="task-feedback-summary" role="status">
            <span className="secondary">最近验证</span>
            {jobError ? (
              <span>验证状态暂时无法读取</span>
            ) : jobLoading && !job ? (
              <Spin size="small" />
            ) : validationState ? (
              <Tag color={validationStates[validationState].color}>
                {validationStates[validationState].label}
              </Tag>
            ) : null}
          </div>
          <div className="task-feedback-actions">
            {jobError && (
              <Button type="link" onClick={refresh}>
                重新读取状态
              </Button>
            )}
            {onInspect && (jobId || validation?.jobId) && (
              <Button type="link" onClick={() => onInspect((jobId ?? validation?.jobId)!)}>
                查看验证详情
              </Button>
            )}
          </div>
        </section>
      )}
    </section>
  );
}

export function Models({
  onDirtyChange,
  onOpenRecords,
}: {
  onDirtyChange: (changed: boolean) => void;
  onOpenRecords?: (tab: 'ai', jobId?: string) => void;
}) {
  const [models, setModels] = useState<AiModels | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [hasChanges, setHasChanges] = useState(false);
  const dirty = useRef({ text: false, image: false, video: false });
  const reload = useCallback(() => setVersion((current) => current + 1), []);
  const markDirty = (capability: AiCapability, changed: boolean) => {
    dirty.current[capability] = changed;
    const next = Object.values(dirty.current).some(Boolean);
    setHasChanges(next);
    onDirtyChange(next);
  };
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!Object.values(dirty.current).some(Boolean)) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      onDirtyChange(false);
    };
  }, [onDirtyChange]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void api<AiModels>('/ai/models', { signal: controller.signal })
      .then((configured) => {
        if (controller.signal.aborted) return;
        setModels(configured);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [version]);
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>模型配置</h1>
          <p className="secondary">分别配置文章写作、图片和动态视频使用的模型。</p>
        </div>
        <div className="heading-actions">
          {onOpenRecords && <Button onClick={() => onOpenRecords('ai')}>查看生成与验证记录</Button>}
          <Button
            onClick={reload}
            aria-label="刷新模型配置"
            loading={loading}
            disabled={hasChanges}
          >
            刷新
          </Button>
        </div>
      </div>
      {error && (
        <Alert
          type="error"
          showIcon
          message={error}
          action={
            <Button onClick={reload} disabled={hasChanges}>
              重新加载
            </Button>
          }
        />
      )}
      {!models && loading && (
        <div className="surface loading-panel">
          <Spin />
          <p className="secondary">正在读取模型配置…</p>
        </div>
      )}
      {models && (
        <div className="model-grid">
          {(['text', 'image', 'video'] as const).map((capability) => (
            <ModelEditor
              key={`${capability}-${models[capability]?.version ?? 0}`}
              capability={capability}
              config={models[capability]}
              onSaved={(value) =>
                setModels((current) => (current ? { ...current, [capability]: value } : current))
              }
              onDirty={(changed) => markDirty(capability, changed)}
              onValidated={reload}
              onInspect={onOpenRecords ? (id) => onOpenRecords('ai', id) : undefined}
            />
          ))}
        </div>
      )}
      <p className="page-footnote">验证详情与历史结果统一保存在“任务记录”中。</p>
    </>
  );
}
