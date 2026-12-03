import { useRef, useState, type FormEvent } from 'react';
import type { ZhihuAccount } from '@tattoo/contracts';
import { api, errorMessage, jsonRequest } from '../../api';
import { Alert, Button, Input } from '../ui';

export function ZhihuAccountForm({
  account,
  onSaved,
  onCancel,
  onDirty,
  onPending,
}: {
  account: ZhihuAccount | null;
  onSaved: (account: ZhihuAccount) => void;
  onCancel: () => void;
  onDirty: () => void;
  onPending: (pending: boolean) => void;
}) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const sending = useRef(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    const appKey = account?.appKey ?? String(data.get('appKey') ?? '').trim();
    const appSecret = String(data.get('appSecret') ?? '').trim();
    if (!name || !appKey || !appSecret) {
      setError('请填写账号名称、App Key 和 App Secret。');
      return;
    }
    sending.current = true;
    setPending(true);
    onPending(true);
    setError('');
    try {
      const saved = await api<ZhihuAccount>(
        account ? `/zhihu/accounts/${account.id}` : '/zhihu/accounts',
        {
          method: account ? 'PATCH' : 'POST',
          ...jsonRequest(account ? { name, appSecret } : { name, appKey, appSecret }),
        },
      );
      form.reset();
      onSaved(saved);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      sending.current = false;
      setPending(false);
      onPending(false);
    }
  }

  return (
    <form className="workspace-form" onSubmit={save} onChange={onDirty}>
      <h3>{account ? '更新知乎授权' : '添加知乎账号'}</h3>
      <p className="form-note">
        使用这个创作者账号获批的知乎 OpenAPI 发布凭证。
        <a
          href="https://www.zhihu.com/playground/zhihu-publisher"
          target="_blank"
          rel="noopener noreferrer"
        >
          申请知乎发布权限
        </a>
      </p>
      <fieldset className="form-fields" disabled={pending}>
        <div className="form-field">
          <label htmlFor="zhihu-account-name">知乎账号名称</label>
          <Input
            id="zhihu-account-name"
            name="name"
            defaultValue={account?.name}
            required
            maxLength={60}
            autoComplete="off"
          />
        </div>
        <div className="form-field">
          <label htmlFor="zhihu-app-key">App Key</label>
          <Input
            id="zhihu-app-key"
            name="appKey"
            defaultValue={account?.appKey}
            readOnly={Boolean(account)}
            required
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="form-field">
          <label htmlFor="zhihu-app-secret">{account ? '新 App Secret' : 'App Secret'}</label>
          <Input
            id="zhihu-app-secret"
            name="appSecret"
            type="password"
            required
            autoComplete="new-password"
            spellCheck={false}
          />
        </div>
      </fieldset>
      {error && <Alert type="error" message={error} />}
      <div className="modal-actions">
        <Button onClick={onCancel} disabled={pending}>
          取消
        </Button>
        <Button htmlType="submit" type="primary" loading={pending}>
          保存知乎授权
        </Button>
      </div>
    </form>
  );
}
