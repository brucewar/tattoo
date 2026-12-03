import { useEffect, useState } from 'react';
import type { Article, RevisionSummary } from '@tattoo/contracts';
import { api, errorMessage } from '../../api';
import type { Page } from '../../ui';
import { Alert, Button } from '../ui';
import './platform-export.css';

const pageSize = 20;

export function SavedRevisionSelect({
  article,
  id,
  label,
  value,
  disabled,
  onChange,
}: {
  article: Article;
  id: string;
  label: string;
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const [history, setHistory] = useState<RevisionSummary[]>([
    {
      id: article.revisionId,
      articleId: article.id,
      version: article.version,
      title: article.title,
      createdAt: article.updatedAt,
    },
  ]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyAttempt, setHistoryAttempt] = useState(0);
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

  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        className="platform-export-select"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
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
            disabled={historyLoading || disabled}
            onClick={() => setPage((value) => value + 1)}
          >
            加载更早的修订
          </Button>
        )
      )}
    </div>
  );
}
