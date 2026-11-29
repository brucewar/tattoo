import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Article, Revision, RevisionSummary } from '@tattoo/contracts';
import { api, errorMessage } from '../../api';
import type { Page } from '../../ui';
import { Alert, Button, Input, Radio, Sheet } from '../ui';
import { assetUrl } from './document';
import { fields } from './model';
import { planPlatformExport, type ExportPlatform } from './platform-export';
import './platform-export.css';

const pageSize = 20;
const platforms: Record<ExportPlatform, { label: string; instructions: string }> = {
  xiaohongshu: {
    label: '小红书',
    instructions: '解压后将 note.txt 中的标题和正文填入笔记，按编号上传配图。',
  },
  zhihu: {
    label: '知乎',
    instructions: '导出包内的 article.md 可与 images 目录一起打开，在知乎编辑器中核对排版后发表。',
  },
  juejin: {
    label: '掘金',
    instructions: '将标题和 Markdown 正文填入掘金编辑器，按正文位置上传 images 目录中的配图。',
  },
};

export function PlatformExport({
  article,
  dirty,
  opener,
  onClose,
}: {
  article: Article;
  dirty: boolean;
  opener: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const saved = useMemo<Revision>(
    () => ({
      ...fields(article),
      id: article.revisionId,
      articleId: article.id,
      version: article.version,
      createdAt: article.updatedAt,
    }),
    [article],
  );
  const [revisionId, setRevisionId] = useState(saved.id);
  const [historical, setHistorical] = useState<Revision | null>(null);
  const [revisionError, setRevisionError] = useState('');
  const [revisionAttempt, setRevisionAttempt] = useState(0);
  const [history, setHistory] = useState<RevisionSummary[]>([saved]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [platform, setPlatform] = useState<ExportPlatform>('xiaohongshu');
  const [action, setAction] = useState<'copy' | 'download' | null>(null);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const operation = useRef<AbortController | null>(null);
  const revision =
    revisionId === saved.id ? saved : historical?.id === revisionId ? historical : null;

  useEffect(() => {
    const controller = new AbortController();
    setHistoryLoading(true);
    setHistoryError('');
    api<Page<RevisionSummary>>(
      `/articles/${article.id}/revisions?page=${page}&pageSize=${pageSize}`,
      {
        signal: controller.signal,
      },
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setHistory((previous) => {
          const rows = new Map(previous.map((item) => [item.id, item]));
          for (const item of result.items) rows.set(item.id, item);
          return [...rows.values()].sort((a, b) => b.version - a.version);
        });
        setHasMore(page * pageSize < result.total);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setHistoryError(errorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setHistoryLoading(false);
      });
    return () => controller.abort();
  }, [article.id, page, historyAttempt]);

  useEffect(() => {
    if (revisionId === saved.id) return;
    const controller = new AbortController();
    api<Revision>(`/articles/${article.id}/revisions/${revisionId}`, { signal: controller.signal })
      .then((item) => {
        if (!controller.signal.aborted) setHistorical(item);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setRevisionError(errorMessage(error));
      });
    return () => controller.abort();
  }, [article.id, saved.id, revisionId, revisionAttempt]);

  useEffect(() => () => operation.current?.abort(), []);
  const preview = useMemo(() => {
    if (!revision) return null;
    try {
      const plan = planPlatformExport(revision, platform);
      return { plan, text: plan.renderText() };
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }, [revision, platform]);

  function clearFeedback() {
    setNotice('');
    setActionError('');
  }

  async function exportContent(kind: 'copy' | 'download') {
    if (!revision || !preview?.plan || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setAction(kind);
    clearFeedback();
    try {
      if (kind === 'copy') {
        await navigator.clipboard.writeText(preview.text);
        if (!controller.signal.aborted) setNotice('文案已复制。');
      } else {
        const { buildPlatformExportZip, exportZipFilename } =
          await import('./platform-export-archive');
        const blob = await buildPlatformExportZip(preview.plan, controller.signal);
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        try {
          const link = document.createElement('a');
          link.href = url;
          link.download = exportZipFilename(revision, platform);
          link.click();
          setNotice('已开始下载导出包。');
        } finally {
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (kind === 'copy') {
        const textarea = document.getElementById(
          'platform-export-preview',
        ) as HTMLTextAreaElement | null;
        textarea?.focus();
        textarea?.select();
        setActionError('浏览器无法写入剪贴板，请手动复制已选中的文案。');
      } else {
        setActionError(errorMessage(error));
      }
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) setAction(null);
    }
  }

  return (
    <Sheet
      open
      title="平台导出"
      onCancel={() => {
        operation.current?.abort();
        onClose();
      }}
      returnFocusRef={opener}
      footer={
        <>
          {(actionError || notice) && (
            <div className="platform-export-feedback">
              {actionError ? (
                <Alert type="error" message={actionError} />
              ) : (
                <span role="status">{notice}</span>
              )}
            </div>
          )}
          <Button
            disabled={!preview?.plan || Boolean(action)}
            loading={action === 'copy'}
            onClick={() => void exportContent('copy')}
          >
            复制文案
          </Button>
          <Button
            type="primary"
            disabled={!preview?.plan || Boolean(action)}
            loading={action === 'download'}
            onClick={() => void exportContent('download')}
          >
            下载 ZIP
          </Button>
        </>
      }
    >
      {dirty && <Alert type="warning" message="当前有未保存修改。导出使用下方选定的已保存修订。" />}
      <div className="form-field">
        <span className="field-label">平台</span>
        <Radio.Group
          aria-label="平台"
          value={platform}
          disabled={Boolean(action)}
          onChange={(event) => {
            setPlatform(event.target.value as ExportPlatform);
            clearFeedback();
          }}
        >
          {Object.entries(platforms).map(([value, { label }]) => (
            <Radio key={value} value={value}>
              {label}
            </Radio>
          ))}
        </Radio.Group>
      </div>
      <div className="form-field">
        <label htmlFor="platform-export-revision">导出修订</label>
        <select
          id="platform-export-revision"
          className="platform-export-select"
          value={revisionId}
          disabled={Boolean(action)}
          onChange={(event) => {
            setRevisionId(event.target.value);
            setRevisionError('');
            setHistorical(null);
            clearFeedback();
          }}
        >
          {history.map((item) => (
            <option key={item.id} value={item.id}>
              v{item.version} · {item.title}
            </option>
          ))}
        </select>
        {historyError ? (
          <Alert
            type="error"
            message={historyError}
            action={
              <Button size="small" onClick={() => setHistoryAttempt((value) => value + 1)}>
                重试读取历史
              </Button>
            }
          />
        ) : (
          hasMore && (
            <Button
              type="text"
              size="small"
              disabled={historyLoading || Boolean(action)}
              onClick={() => setPage((value) => value + 1)}
            >
              加载更早的修订
            </Button>
          )
        )}
      </div>
      {revisionError && (
        <Alert
          type="error"
          message={revisionError}
          action={
            <Button
              size="small"
              onClick={() => {
                setRevisionError('');
                setRevisionAttempt((value) => value + 1);
              }}
            >
              重新读取修订
            </Button>
          }
        />
      )}
      {!revision && !revisionError && <p role="status">正在读取所选修订…</p>}
      {preview?.error && <Alert type="error" message={preview.error} />}
      {preview?.plan && (
        <>
          <div className="form-field">
            <label htmlFor="platform-export-preview">
              {preview.plan.textFileName === 'note.txt' ? '文案预览' : 'Markdown 预览'}
            </label>
            <Input.TextArea id="platform-export-preview" readOnly value={preview.text} rows={12} />
            <p className="form-note">{platforms[platform].instructions}</p>
          </div>
          {preview.plan.assets.length > 0 ? (
            <section aria-label="导出图片">
              <h3>图片顺序（{preview.plan.assets.length}）</h3>
              <ol className="platform-export-images">
                {preview.plan.assets.map((asset, index) => (
                  <li key={asset.assetId}>
                    <img src={assetUrl(asset.assetId)} alt="" loading="lazy" />
                    <span>
                      {index + 1} · {asset.role === 'cover' ? '封面' : '正文图'}
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          ) : (
            <p className="secondary">此修订仅导出文案。</p>
          )}
        </>
      )}
    </Sheet>
  );
}
