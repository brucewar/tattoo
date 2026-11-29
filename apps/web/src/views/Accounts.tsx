import { useEffect, useState } from 'react';
import { Alert, Button, Input, Sheet, Pagination, Spin } from '../components/ui';
import type { Account } from '@tattoo/contracts';
import { api, errorMessage, jsonRequest } from '../api';
import { Capability, type Page } from '../ui';
import { TestDraft } from '../components/TestDraft';

function AccountEditor({
  account,
  onClose,
  onSaved,
  onDirtyChange,
}: {
  account: Account | null;
  onClose: () => void;
  onSaved: (account: Account) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [values, setValues] = useState({
    name: account?.name ?? '',
    appId: account?.appId ?? '',
    appSecret: '',
  });
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof typeof values, string>>>({});
  const dirty =
    values.name !== (account?.name ?? '') ||
    values.appId !== (account?.appId ?? '') ||
    Boolean(values.appSecret);
  useEffect(() => {
    onDirtyChange?.(dirty || pending);
    return () => onDirtyChange?.(false);
  }, [dirty, pending, onDirtyChange]);
  useEffect(() => {
    if (!dirty && !pending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, pending]);
  function close() {
    if (pending) return;
    if (dirty && !window.confirm('公众号配置有未保存修改。确定关闭并放弃修改吗？')) return;
    onClose();
  }
  const fieldIds = {
    name: 'account-name-field',
    appId: 'account-app-id',
    appSecret: 'account-app-secret',
  };
  function change(field: keyof typeof values, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
  }
  function invalid(field: keyof typeof values, message: string) {
    setError('');
    setFieldErrors({ [field]: message });
    requestAnimationFrame(() => document.getElementById(fieldIds[field])?.focus());
  }
  async function save(values: { name: string; appId: string; appSecret?: string }) {
    if (pending) return;
    if (!values.name.trim()) {
      invalid('name', '请输入账号名称');
      return;
    }
    const secret = values.appSecret?.trim() ?? '';
    if ((!account && !secret) || (secret && (secret.length < 16 || secret.length > 128))) {
      invalid('appSecret', secret ? 'AppSecret 长度应为 16–128 个字符' : '请输入 AppSecret');
      return;
    }
    setFieldErrors({});
    setPending(true);
    setError('');
    try {
      const body = account
        ? {
            name: values.name,
            ...(values.appSecret?.trim() ? { appSecret: values.appSecret.trim() } : {}),
          }
        : values;
      const saved = await api<Account>(account ? `/accounts/${account.id}` : '/accounts', {
        method: account ? 'PATCH' : 'POST',
        ...jsonRequest(body),
      });
      onSaved(saved);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }
  return (
    <Sheet
      open
      title={account ? '编辑公众号配置' : '新增公众号'}
      footer={null}
      onCancel={close}
      maskClosable={!pending}
      closable={!pending}
      destroyOnClose
    >
      <p className="secondary">凭证由后端加密保存，保存后不会返回 AppSecret 明文。</p>
      {error && <Alert type="error" showIcon message={error} />}
      <form
        className="workspace-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save(values);
        }}
      >
        <fieldset className="form-fields" disabled={pending}>
          <div className="form-field">
            <label htmlFor="account-name-field">账号名称</label>
            <Input
              id="account-name-field"
              required
              placeholder="例如：我的公众号"
              autoComplete="off"
              maxLength={60}
              value={values.name}
              aria-invalid={Boolean(fieldErrors.name) || undefined}
              aria-describedby={fieldErrors.name ? 'account-name-error' : undefined}
              onChange={(event) => change('name', event.target.value)}
            />
            {fieldErrors.name && (
              <p id="account-name-error" className="inline-error" role="alert">
                {fieldErrors.name}
              </p>
            )}
          </div>
          <div className="form-field">
            <label htmlFor="account-app-id">AppID</label>
            <Input
              id="account-app-id"
              required
              pattern="wx[a-zA-Z0-9]{8,40}"
              title="请输入以 wx 开头的公众号 AppID"
              disabled={Boolean(account)}
              autoComplete="off"
              placeholder="wx…"
              value={values.appId}
              aria-describedby="account-app-id-help"
              onChange={(event) => change('appId', event.target.value)}
            />
            <p className="form-note" id="account-app-id-help">
              {account
                ? '创建后不能修改 AppID；请新增账号来接入其他公众号。'
                : '请填写微信开发者平台中的公众号 AppID。'}
            </p>
          </div>
          <div className="form-field">
            <label htmlFor="account-app-secret">
              {account ? '轮换 AppSecret（可选）' : 'AppSecret'}
            </label>
            <Input.Password
              id="account-app-secret"
              required={!account}
              autoComplete="new-password"
              placeholder={account ? '留空表示保留现有密钥' : '请输入 AppSecret'}
              maxLength={128}
              value={values.appSecret}
              aria-invalid={Boolean(fieldErrors.appSecret) || undefined}
              aria-describedby={`account-app-secret-help${fieldErrors.appSecret ? ' account-app-secret-error' : ''}`}
              onChange={(event) => change('appSecret', event.target.value)}
            />
            {fieldErrors.appSecret && (
              <p id="account-app-secret-error" className="inline-error" role="alert">
                {fieldErrors.appSecret}
              </p>
            )}
            <p className="form-note" id="account-app-secret-help">
              {account
                ? '留空保留现有密钥。轮换后需要重新验证接口能力。'
                : '只在自己的实例中填写，不要提交到代码仓库。'}
            </p>
          </div>
        </fieldset>
        <div className="modal-actions">
          <Button onClick={close} disabled={pending}>
            取消
          </Button>
          <Button type="primary" htmlType="submit" loading={pending}>
            {account ? '保存配置' : '保存公众号'}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
export function Accounts({
  remoteWritesEnabled,
  onInspectRecords,
  onDirtyChange,
}: {
  remoteWritesEnabled: boolean;
  onInspectRecords: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verificationError, setVerificationError] = useState('');
  const [editor, setEditor] = useState<{ account: Account | null } | null>(null);
  const [testAccount, setTestAccount] = useState<Account | null>(null);
  const selected = accounts.find((account) => account.id === selectedId) ?? null;
  const reload = () => setVersion((value) => value + 1);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    api<Page<Account> | Account[]>(`/accounts?page=${page}&pageSize=20`, {
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        const items = Array.isArray(result) ? result : result.items;
        setAccounts(items);
        setTotal(Array.isArray(result) ? items.length : result.total);
        setSelectedId((current) =>
          items.some((account) => account.id === current) ? current : (items[0]?.id ?? null),
        );
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [page, version]);
  async function verify() {
    if (!selected) return;
    setVerifying(true);
    setError('');
    setVerificationError('');
    setNotice('');
    try {
      const result = await api<{ account: Account; draftCount: number | null }>(
        `/accounts/${selected.id}/verify`,
        { method: 'POST', timeoutMs: 70000 },
      );
      const updated = result.account;
      setAccounts((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      if (updated.capabilities.readDraft.status === 'supported')
        setNotice(
          `只读验证通过${result.draftCount === null ? '' : `，当前草稿数量为 ${result.draftCount}`}。这不代表新增草稿权限已验证。`,
        );
    } catch (failure) {
      setVerificationError(errorMessage(failure));
      reload();
    } finally {
      setVerifying(false);
    }
  }
  function closeTest() {
    setTestAccount(null);
    reload();
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>公众号账号</h1>
          <p className="secondary">管理公众号连接，验证权限后存入微信草稿箱。</p>
        </div>
        <Button
          type="primary"
          onClick={() => {
            setNotice('');
            setEditor({ account: null });
          }}
        >
          新增公众号
        </Button>
      </div>
      {!remoteWritesEnabled && (
        <Alert
          className="write-banner"
          type="info"
          showIcon
          message="远程写入尚未启用"
          description="可以保存账号并执行只读验证。创建测试草稿前，请由部署管理员启用远程写入。"
        />
      )}
      {error && (
        <Alert
          type="error"
          showIcon
          message={error}
          action={
            <Button onClick={reload} loading={loading} aria-label="重新加载公众号账号">
              重新加载
            </Button>
          }
        />
      )}
      {verificationError && <Alert type="error" showIcon message={verificationError} />}
      {notice && (
        <Alert type="success" showIcon message={notice} closable onClose={() => setNotice('')} />
      )}
      {loading && accounts.length === 0 ? (
        <div className="loading-panel surface">
          <Spin />
          <p className="secondary">正在读取公众号配置…</p>
        </div>
      ) : error && accounts.length === 0 ? null : accounts.length === 0 ? (
        <div className="surface empty-accounts">
          <span className="empty-letter">T.</span>
          <h2>接入第一个公众号</h2>
          <p className="secondary">准备好 AppID 和 AppSecret，即可在这里完成接口验证。</p>
          <Button type="primary" onClick={() => setEditor({ account: null })}>
            新增公众号
          </Button>
          <p className="form-note">只读验证不会上传图片或创建草稿。</p>
        </div>
      ) : (
        <div className="account-layout">
          <aside className="account-list surface" aria-label="选择公众号">
            <div className="list-heading">
              <span>已接入账号</span>
              <span className="secondary">{total}</span>
            </div>
            {accounts.map((account) => (
              <button
                key={account.id}
                type="button"
                className={`account-select ${account.id === selectedId ? 'selected' : ''}`}
                aria-pressed={account.id === selectedId}
                onClick={() => {
                  setSelectedId(account.id);
                  setNotice('');
                  setError('');
                  setVerificationError('');
                }}
              >
                <span className="account-avatar">{account.name.slice(0, 1)}</span>
                <span>
                  <strong>{account.name}</strong>
                  <code>{account.appId}</code>
                </span>
              </button>
            ))}
          </aside>
          {selected && (
            <section className="account-detail surface" aria-labelledby="account-name">
              <div className="account-detail-heading">
                <div>
                  <span className="platform-label">微信公众号</span>
                  <h2 id="account-name">{selected.name}</h2>
                  <code className="secondary">{selected.appId}</code>
                </div>
                <Button onClick={() => setEditor({ account: selected })} disabled={verifying}>
                  编辑配置
                </Button>
              </div>
              <div className="capability-grid">
                <Capability title="读取草稿" value={selected.capabilities.readDraft} />
                <Capability title="新增草稿" value={selected.capabilities.saveDraft} />
              </div>
              <div className="account-step">
                <div>
                  <h3>只读验证</h3>
                  <p className="secondary">
                    检查凭证并读取草稿数量。不会上传图片、创建草稿或调用发表接口。
                  </p>
                </div>
                <Button onClick={verify} loading={verifying}>
                  执行只读验证
                </Button>
              </div>
              <div className="account-step">
                <div>
                  <h3>创建测试草稿</h3>
                  <p className="secondary">
                    选择一张本地封面，以固定测试正文验证真实的新增草稿能力。
                  </p>
                </div>
                <Button
                  type="primary"
                  disabled={!remoteWritesEnabled || verifying}
                  onClick={() => setTestAccount(selected)}
                >
                  创建测试草稿
                </Button>
              </div>
              <div className="connection-guide">
                <h4>接入提示</h4>
                <p>
                  若微信返回 <code>40164</code>，请将错误中报告的公网出口 IP
                  加入白名单。群晖内网地址和 DDNS 不能代替实际出站公网 IP。
                </p>
                <p>“已验证可用”记录的是当次接口结果。密钥轮换或平台权限变化后，需要重新验证。</p>
              </div>
            </section>
          )}
        </div>
      )}
      {total > 20 && (
        <Pagination
          className="pagination"
          current={page}
          pageSize={20}
          total={total}
          showSizeChanger={false}
          onChange={setPage}
        />
      )}
      <p className="page-footnote">平台凭证加密保存 · 读取与新增权限分别验证 · 首版只存草稿</p>
      {editor && (
        <AccountEditor
          key={editor.account?.id ?? 'new'}
          account={editor.account}
          onDirtyChange={onDirtyChange}
          onClose={() => setEditor(null)}
          onSaved={(account) => {
            setEditor(null);
            setPage(1);
            setSelectedId(account.id);
            setNotice('公众号配置已保存。');
            reload();
          }}
        />
      )}
      {testAccount && (
        <TestDraft
          key={testAccount.id}
          account={testAccount}
          remoteWritesEnabled={remoteWritesEnabled}
          onClose={closeTest}
          onInspectRecords={() => {
            closeTest();
            onInspectRecords();
          }}
        />
      )}
    </>
  );
}
