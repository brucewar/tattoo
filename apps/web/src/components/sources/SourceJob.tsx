import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Empty, Sheet, Spin, Tag } from '../ui';
import type { SourceJob, SourceJobState as JobState } from '@tattoo/contracts';
import { api, errorMessage } from '../../api';
import { date } from '../../ui';
import { SourceDetailContent, SourceLink } from './SourceDetail';

export const sourceJobLabels = { URL: '链接采集', FEED: 'RSS 拉取', SEARCH: '搜索' } as const;
export const sourceJobPending = (job: { state: JobState }) =>
  job.state === 'QUEUED' || job.state === 'RUNNING';

const states: Record<JobState, { text: string; color: string }> = {
  QUEUED: { text: '排队中', color: 'default' },
  RUNNING: { text: '获取中', color: 'processing' },
  SUCCEEDED: { text: '已完成', color: 'success' },
  FAILED: { text: '获取失败', color: 'error' },
  UNCERTAIN: { text: '结果待核对', color: 'warning' },
};

export function SourceJobState({ state }: { state: JobState }) {
  return <Tag color={states[state].color}>{states[state].text}</Tag>;
}

export function SourceJobContent({
  job,
  disabled = false,
  onCollect,
  onViewSource,
  collectLabel = '采集这条资料',
  collectedUrls,
}: {
  job: SourceJob;
  disabled?: boolean;
  onCollect?: (url: string) => void;
  onViewSource: (id: string) => void;
  collectLabel?: string;
  collectedUrls?: ReadonlySet<string>;
}) {
  return (
    <>
      <p className="source-link">
        {sourceJobLabels[job.kind]} · {job.query || job.url || 'RSS 订阅'} · {date(job.createdAt)}
      </p>
      {sourceJobPending(job) && (
        <p role="status" className="secondary">
          后台正在处理，离开后可在“任务记录”中找回。
        </p>
      )}
      {job.error && (
        <Alert
          type={job.state === 'UNCERTAIN' ? 'warning' : 'error'}
          showIcon
          message={job.error}
        />
      )}
      {job.state === 'UNCERTAIN' && (
        <p className="form-note">
          请先核对服务记录。再次搜索会发起新的收费请求，系统不会自动重发。
        </p>
      )}
      {job.result && (
        <>
          {job.kind !== 'SEARCH' && (
            <p>
              新建 {job.result.created} 份，更新 {job.result.updated} 份资料；重复链接保留原资料。
            </p>
          )}
          {job.kind === 'SEARCH' && job.result.items.length === 0 && (
            <Empty description="本次没有搜索到候选结果" />
          )}
          {job.result.items.map((item, index) => (
            <article className="source-result" key={`${item.url}-${index}`}>
              <h3>{item.title || '未命名搜索结果'}</h3>
              <SourceLink url={item.url} />
              <p className="source-snippet">{item.snippet}</p>
              {onCollect && (
                <Button
                  disabled={disabled || collectedUrls?.has(item.url)}
                  onClick={() => onCollect(item.url)}
                  aria-label={`采集搜索结果：${item.title || item.url}`}
                >
                  {collectedUrls?.has(item.url) ? '已保存' : collectLabel}
                </Button>
              )}
            </article>
          ))}
          <div className="source-actions">
            {job.result.sourceIds.map((id, index) => (
              <Button key={id} onClick={() => onViewSource(id)}>
                查看资料 {index + 1}
              </Button>
            ))}
          </div>
        </>
      )}
    </>
  );
}

export function SourceJobDetail({
  id,
  onClose,
  onCollect,
}: {
  id: string;
  onClose: () => void;
  onCollect?: (url: string) => void;
}) {
  const { job, error, loading, refresh } = useSourceJob(id);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const sourceOpener = useRef<HTMLElement | null>(null);
  const sourcePane = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (sourceId) sourcePane.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [sourceId]);
  function returnToJob() {
    setSourceId(null);
    requestAnimationFrame(() => {
      if (sourceOpener.current?.isConnected) sourceOpener.current.focus();
    });
  }
  return (
    <Sheet
      open
      title={sourceId ? '资料详情' : '资料任务详情'}
      footer={null}
      width={760}
      onCancel={onClose}
    >
      <div hidden={Boolean(sourceId)}>
        {!job && loading && <Spin />}
        {error && (
          <Alert
            type="error"
            message={error}
            action={<Button onClick={refresh}>重新读取任务</Button>}
          />
        )}
        {job && (
          <>
            <div className="source-heading">
              <h2>{sourceJobLabels[job.kind]}</h2>
              <SourceJobState state={job.state} />
            </div>
            <SourceJobContent
              job={job}
              onCollect={onCollect}
              collectLabel="去采集这条资料"
              onViewSource={(nextId) => {
                sourceOpener.current =
                  document.activeElement instanceof HTMLElement ? document.activeElement : null;
                setSourceId(nextId);
              }}
            />
            {job.kind === 'SEARCH' && Boolean(job.result?.items.length) && (
              <p className="form-note">
                搜索候选尚未保存为资料。选择后会打开采集表单，确认链接再提交。
              </p>
            )}
          </>
        )}
        <div className="modal-actions">
          <Button onClick={refresh}>刷新任务</Button>
          <Button onClick={onClose}>关闭</Button>
        </div>
      </div>
      {sourceId && (
        <div ref={sourcePane}>
          <Button onClick={returnToJob}>返回任务详情</Button>
          <SourceDetailContent id={sourceId} />
        </div>
      )}
    </Sheet>
  );
}

export function useSourceJob(id: string | null) {
  const [job, setJob] = useState<SourceJob | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    setJob(null);
    setError('');
  }, [id]);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      setLoading(true);
      try {
        const result = await api<SourceJob>(`/sources/jobs/${id}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setJob(result);
        setError('');
        if (sourceJobPending(result)) timer = setTimeout(() => void load(), 1500);
      } catch (failure) {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [id, version]);
  return { job, loading, error, refresh };
}
