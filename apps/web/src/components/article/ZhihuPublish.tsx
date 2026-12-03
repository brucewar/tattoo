import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Article, ZhihuAccount, ZhihuArticleOptions, ZhihuPreview } from '@tattoo/contracts';
import { api, ApiError, errorMessage, jsonRequest } from '../../api';
import { isDemo } from '../../demo/mode';
import type { DeliveryRecord } from '../../ui';
import { Alert, Button, Checkbox, Sheet } from '../ui';
import { DeliveryDetail } from '../DeliveryDetail';
import { SavedRevisionSelect } from './SavedRevisionSelect';
import { ZhihuAccountForm } from './ZhihuAccountForm';

const defaultOptions: ZhihuArticleOptions = {
  creationStatement: null,
  commentPermission: 'all',
  tableOfContentsEnabled: false,
};

function PublishReview({
  revisionId,
  account,
  options,
  remoteWritesEnabled,
  onPending,
  onDelivery,
  onClose,
}: {
  revisionId: string;
  account: ZhihuAccount;
  options: ZhihuArticleOptions;
  remoteWritesEnabled: boolean;
  onPending: (pending: boolean) => void;
  onDelivery: (id: string) => void;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<ZhihuPreview | null>(null);
  const [error, setError] = useState('');
  const [reviewAttempt, setReviewAttempt] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const sending = useRef(false);
  const revisionAccount = { revisionId, accountId: account.id };

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setPreview(null);
    setConfirmed(false);
    api<ZhihuPreview>('/zhihu/preview', {
      method: 'POST',
      ...jsonRequest({ revisionId, accountId: account.id, options }),
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (
          result.revisionId !== revisionId ||
          result.account.id !== account.id ||
          result.options.creationStatement !== options.creationStatement ||
          result.options.commentPermission !== options.commentPermission ||
          result.options.tableOfContentsEnabled !== options.tableOfContentsEnabled
        ) {
          setError('预览与所选修订或设置不一致，请重新获取。');
          return;
        }
        setPreview(result);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      });
    return () => controller.abort();
  }, [revisionId, account.id, options, reviewAttempt]);

  const allowed = Boolean(
    !isDemo &&
    remoteWritesEnabled &&
    preview?.canSubmit &&
    !preview.problems.length &&
    (!preview.existingDelivery || preview.existingDelivery.state === 'FAILED') &&
    !uncertain &&
    !pending,
  );

  async function submit() {
    if (!allowed || !confirmed || !preview || sending.current) return;
    sending.current = true;
    setPending(true);
    onPending(true);
    setError('');
    try {
      const record = await api<DeliveryRecord>('/zhihu/publish', {
        method: 'POST',
        ...jsonRequest({
          ...revisionAccount,
          options: preview.options,
          previewKey: preview.previewKey,
          confirmed: true,
        }),
      });
      onDelivery(record.id);
    } catch (failure) {
      const rejected = failure instanceof ApiError && failure.status >= 400 && failure.status < 500;
      if (!rejected) setUncertain(true);
      setPreview(null);
      setConfirmed(false);
      setError(errorMessage(failure));
    } finally {
      sending.current = false;
      setPending(false);
      onPending(false);
    }
  }

  return (
    <>
      {error && <Alert type="error" message={error} />}
      {uncertain && <Alert type="warning" message="发布请求的结果尚待核对。请查询这次投递记录。" />}
      {!preview && !error && <p role="status">正在生成知乎预览…</p>}
      {error && !preview && (
        <Button onClick={() => setReviewAttempt((n) => n + 1)}>
          {uncertain ? '查询本次投递' : '重新获取预览'}
        </Button>
      )}
      {preview && (
        <>
          <div className="preview-paper zhihu-preview">
            <h2>{preview.title}</h2>
            <p className="secondary">
              修订 v{preview.version} · {preview.account.name}
            </p>
            <iframe
              title="知乎正文预览"
              sandbox="allow-same-origin"
              onLoad={(event) => {
                const doc = event.currentTarget.contentDocument;
                doc?.addEventListener('click', (click) => {
                  if ((click.target as Element | null)?.closest?.('a')) click.preventDefault();
                });
                doc?.addEventListener('keydown', (key) => {
                  if (key.key === 'Escape' && !sending.current) {
                    key.preventDefault();
                    onClose();
                  }
                });
              }}
              srcDoc={`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>:root{color-scheme:light}body{margin:0;padding:4px;color:#222;background:#fff;font:16px/1.7 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{overflow-x:auto}</style></head><body>${preview.html}</body></html>`}
            />
          </div>
          {preview.coverExcluded && (
            <p className="form-note">
              知乎文章只发送正文中的图片。本修订的独立封面未包含在正文中。
            </p>
          )}
          {preview.problems.map((problem) => (
            <Alert key={problem} type="warning" message={problem} />
          ))}
          {preview.existingDelivery && (
            <Button onClick={() => onDelivery(preview.existingDelivery!.id)}>
              查看已有知乎投递
            </Button>
          )}
          {uncertain && !preview.existingDelivery && (
            <>
              <p className="form-note">
                尚未查到此修订的投递记录。可以继续查询，也可以重新预览后确认同一账号和修订。
              </p>
              <Button onClick={() => setReviewAttempt((n) => n + 1)}>查询本次投递</Button>
              <Button
                onClick={() => {
                  setUncertain(false);
                  setReviewAttempt((n) => n + 1);
                }}
              >
                重新预览
              </Button>
            </>
          )}
          {!uncertain &&
            (!preview.existingDelivery || preview.existingDelivery.state === 'FAILED') && (
              <>
                {preview.existingDelivery?.state === 'FAILED' && (
                  <p className="form-note">
                    上次发布已失败。核对本次预览并确认后，将重新提交这份修订。
                  </p>
                )}
                <Checkbox
                  checked={confirmed}
                  disabled={!allowed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                >
                  我已核对预览，确认以所选账号公开发表此修订
                </Checkbox>
                <div className="modal-actions">
                  <Button
                    type="primary"
                    disabled={!allowed || !confirmed}
                    loading={pending}
                    onClick={submit}
                  >
                    确认发布到知乎
                  </Button>
                </div>
              </>
            )}
        </>
      )}
    </>
  );
}

export function ZhihuPublish({
  article,
  dirty,
  opener,
  remoteWritesEnabled,
  onClose,
}: {
  article: Article;
  dirty: boolean;
  opener: RefObject<HTMLElement | null>;
  remoteWritesEnabled: boolean;
  onClose: () => void;
}) {
  const [revisionId, setRevisionId] = useState(article.revisionId);
  const [accounts, setAccounts] = useState<ZhihuAccount[]>([]);
  const [accountId, setAccountId] = useState('');
  const [accountAttempt, setAccountAttempt] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [accountForm, setAccountForm] = useState<'add' | 'update' | null>(null);
  const [dirtyCredentials, setDirtyCredentials] = useState(false);
  const [pending, setPending] = useState(false);
  const [deliveryId, setDeliveryId] = useState('');
  const [options, setOptions] = useState<ZhihuArticleOptions>(defaultOptions);
  const selected = accounts.find((a) => a.id === accountId);

  useEffect(() => {
    if (!dirtyCredentials && !pending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirtyCredentials, pending]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    api<ZhihuAccount[]>('/zhihu/accounts', { signal: controller.signal })
      .then((rows) => {
        if (controller.signal.aborted) return;
        setAccounts(rows);
        if (rows.length === 1) setAccountId(rows[0]!.id);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [accountAttempt]);

  function closeFormOrPanel(panel: boolean) {
    if (pending || (dirtyCredentials && !window.confirm('知乎授权有未保存的修改。确定放弃吗？')))
      return;
    setDirtyCredentials(false);
    setAccountForm(null);
    if (panel) onClose();
  }

  return (
    <Sheet
      open
      title="发布到知乎"
      returnFocusRef={opener}
      width={720}
      footer={null}
      closable={!pending}
      maskClosable={false}
      onCancel={() => closeFormOrPanel(true)}
    >
      {deliveryId ? (
        <DeliveryDetail
          key={deliveryId}
          id={deliveryId}
          remoteWritesEnabled={remoteWritesEnabled}
          onReviewZhihu={() => setDeliveryId('')}
        />
      ) : accountForm ? (
        <ZhihuAccountForm
          account={accountForm === 'update' && selected ? selected : null}
          onPending={setPending}
          onDirty={() => setDirtyCredentials(true)}
          onCancel={() => closeFormOrPanel(false)}
          onSaved={(account) => {
            setAccounts((rows) => [...rows.filter((a) => a.id !== account.id), account]);
            setAccountId(account.id);
            setAccountForm(null);
            setDirtyCredentials(false);
          }}
        />
      ) : (
        <>
          {dirty && (
            <Alert type="warning" message="当前有未保存修改。发布将使用下方选定的已保存修订。" />
          )}
          {isDemo ? (
            <Alert
              type="info"
              message="演示使用示例账号，仅供预览。正式发布请在自托管实例中配置知乎授权。"
            />
          ) : (
            !remoteWritesEnabled && (
              <Alert
                type="info"
                message="远程写入尚未启用。"
                description="预览可用。要公开发表，请由部署管理员设置 REMOTE_WRITES_ENABLED=true 并重启 API 和 Worker。"
              />
            )
          )}
          <SavedRevisionSelect
            article={article}
            id="zhihu-revision"
            label="发布修订"
            value={revisionId}
            disabled={pending}
            onChange={setRevisionId}
          />
          {loadError && (
            <Alert
              type="error"
              message={loadError}
              action={
                <Button onClick={() => setAccountAttempt((n) => n + 1)}>重新加载知乎账号</Button>
              }
            />
          )}
          <div className="form-field">
            <label htmlFor="zhihu-account">知乎账号</label>
            <select
              className="platform-export-select"
              id="zhihu-account"
              value={accountId}
              disabled={pending || loading}
              onChange={(e) => setAccountId(e.target.value)}
            >
              <option value="">{loading ? '正在读取知乎账号…' : '请选择知乎账号'}</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            {!loading && !loadError && !accounts.length && (
              <p className="form-note">添加已获发布权限的知乎账号后即可预览。</p>
            )}
            {!isDemo && (
              <div className="heading-actions">
                <Button
                  size="small"
                  disabled={pending || loading}
                  onClick={() => setAccountForm('add')}
                >
                  添加知乎账号
                </Button>
                {selected && (
                  <Button size="small" disabled={pending} onClick={() => setAccountForm('update')}>
                    更新知乎授权
                  </Button>
                )}
              </div>
            )}
          </div>
          {selected && (
            <>
              <div className="form-field">
                <label htmlFor="zhihu-statement">创作声明</label>
                <select
                  id="zhihu-statement"
                  className="platform-export-select"
                  value={options.creationStatement ?? ''}
                  disabled={pending}
                  onChange={(e) =>
                    setOptions({
                      ...options,
                      creationStatement: (e.target.value ||
                        null) as ZhihuArticleOptions['creationStatement'],
                    })
                  }
                >
                  <option value="">无</option>
                  <option value="ai_creation">包含 AI 辅助创作</option>
                  <option value="spoiler">含剧透</option>
                  <option value="medical_advice">含医疗建议</option>
                  <option value="fictional_creation">虚构创作</option>
                  <option value="contain_finance">含财经内容</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="zhihu-comments">评论设置</label>
                <select
                  id="zhihu-comments"
                  className="platform-export-select"
                  value={options.commentPermission}
                  disabled={pending}
                  onChange={(e) =>
                    setOptions({
                      ...options,
                      commentPermission: e.target.value as ZhihuArticleOptions['commentPermission'],
                    })
                  }
                >
                  <option value="all">所有人可评论</option>
                  <option value="nobody">关闭评论</option>
                  <option value="followee">我关注的人可评论</option>
                  <option value="follower">关注我的人可评论</option>
                  <option value="censor">评论需审核</option>
                </select>
              </div>
              <Checkbox
                checked={options.tableOfContentsEnabled}
                disabled={pending}
                onChange={(e) =>
                  setOptions({ ...options, tableOfContentsEnabled: e.target.checked })
                }
              >
                启用文章目录
              </Checkbox>
              <PublishReview
                key={JSON.stringify([revisionId, selected.id, selected.credentialVersion, options])}
                revisionId={revisionId}
                account={selected}
                options={options}
                remoteWritesEnabled={remoteWritesEnabled}
                onPending={setPending}
                onDelivery={setDeliveryId}
                onClose={onClose}
              />
            </>
          )}
        </>
      )}
    </Sheet>
  );
}
