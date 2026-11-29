import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Sheet, Spin } from '../ui';
import type { Source } from '@tattoo/contracts';
import { api, errorMessage } from '../../api';
import { date } from '../../ui';

export function SourceLink({ url, children }: { url: string; children?: ReactNode }) {
  let valid = false;
  try {
    const parsed = new URL(url);
    valid = ['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch {
    /* Render invalid historical addresses as text. */
  }
  return valid ? (
    <a className="source-link" href={url} target="_blank" rel="noopener noreferrer">
      {children ?? url}
    </a>
  ) : (
    <span className="source-link">{children ?? url}</span>
  );
}

export function SourceDetail({
  onClose,
  ...props
}: {
  id: string;
  version?: number;
  disabled?: boolean;
  onCollect?: (url: string) => void;
  onClose: () => void;
}) {
  return (
    <Sheet open title="资料详情" width={760} footer={null} onCancel={onClose}>
      <SourceDetailContent {...props} onClose={onClose} />
    </Sheet>
  );
}

export function SourceDetailContent({
  id,
  version = 0,
  disabled = false,
  onCollect,
  onClose,
}: {
  id: string;
  version?: number;
  disabled?: boolean;
  onCollect?: (url: string) => void;
  onClose?: () => void;
}) {
  const [source, setSource] = useState<Source | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setSource(null);
    void api<Source>(`/sources/${id}`, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setSource(value);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id, version, reload]);
  return (
    <>
      {loading && <Spin />}
      {error && (
        <Alert
          type="error"
          showIcon
          message={error}
          action={<Button onClick={() => setReload((x) => x + 1)}>重新读取</Button>}
        />
      )}
      {source && (
        <>
          <h2 className="source-detail-title">{source.title || '未命名资料'}</h2>
          <SourceLink url={source.url} />
          {source.resolvedUrl && source.resolvedUrl !== source.url && (
            <p className="secondary">
              实际页面：
              <SourceLink url={source.resolvedUrl} />
            </p>
          )}
          <p className="secondary">
            获取于 {date(source.fetchedAt)}
            {source.publishedAt
              ? ` · 原文发布于 ${date(source.publishedAt)}`
              : ' · 原文发布时间未知'}
          </p>
          {source.feedUrl && (
            <p className="secondary">
              RSS 来源：
              <SourceLink url={source.feedUrl} />
            </p>
          )}
          {source.contentKind === 'feed' && (
            <Alert
              type="info"
              showIcon
              message="这是 RSS 提供的文字，可能仅为摘要。需要全文时，请明确抓取原文页面。"
            />
          )}
          <div className="source-body" aria-label="已保存资料内容">
            {source.text || '此条资料还没有可用文字，可尝试抓取正文。'}
          </div>
          <p className="form-note">
            在文章编辑器的“AI 写文章”中选择这份资料，后台会保存本次使用的内容快照。
          </p>
        </>
      )}
      {(onCollect || onClose) && (
        <div className="modal-actions">
          {source && onCollect && (
            <Button disabled={disabled} onClick={() => onCollect(source.url)}>
              {source.contentKind === 'feed' ? '抓取正文' : '重新抓取正文'}
            </Button>
          )}
          {onClose && <Button onClick={onClose}>关闭</Button>}
        </div>
      )}
    </>
  );
}
