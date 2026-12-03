import { useEffect, useState } from 'react';
import { Tabs } from 'radix-ui';
import type { AiGenerationSummary, SourceJob } from '@tattoo/contracts';
import { Alert, Button, Empty, Pagination, Sheet, Spin } from '../components/ui';
import { api, errorMessage } from '../api';
import { date, isZhihuDelivery, StateTag, type Page, type DeliveryRecord } from '../ui';
import { DeliveryDetail } from '../components/DeliveryDetail';
import {
  GenerationDetail,
  GenerationState,
  generationLabels,
  protocolLabels,
} from '../components/ai/Generation';
import { SourceJobDetail, SourceJobState, sourceJobLabels } from '../components/sources/SourceJob';
import './workspace-tasks.css';

type RecordTab = 'deliveries' | 'ai' | 'sources';
const recordTypes = [
  { id: 'deliveries', label: '平台投递', empty: '还没有投递记录', endpoint: '/deliveries' },
  { id: 'ai', label: 'AI 生成与验证', empty: '还没有生成或模型验证任务', endpoint: '/ai/jobs' },
  {
    id: 'sources',
    label: '资料采集与搜索',
    empty: '还没有采集或搜索任务',
    endpoint: '/sources/jobs',
  },
] as const;

export function Records({
  remoteWritesEnabled,
  initialTab = 'deliveries',
  initialJobId,
  onCollectSource,
}: {
  remoteWritesEnabled: boolean;
  initialTab?: RecordTab;
  initialJobId?: string;
  onCollectSource?: (url: string) => void;
}) {
  const [tab, setTab] = useState<RecordTab>(initialTab);
  const [pages, setPages] = useState<Record<RecordTab, number>>({
    deliveries: 1,
    ai: 1,
    sources: 1,
  });
  const [deliveries, setDeliveries] = useState<DeliveryRecord[]>([]);
  const [generations, setGenerations] = useState<AiGenerationSummary[]>([]);
  const [sources, setSources] = useState<SourceJob[]>([]);
  const [total, setTotal] = useState(0);
  const [loadedPage, setLoadedPage] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<{ type: RecordTab; id: string } | null>(() =>
    initialJobId ? { type: initialTab, id: initialJobId } : null,
  );
  const [version, setVersion] = useState(0);
  const page = pages[tab];
  const activeType = recordTypes.find((item) => item.id === tab)!;
  const pageKey = `${tab}:${page}`;
  const count =
    loadedPage === pageKey
      ? tab === 'deliveries'
        ? deliveries.length
        : tab === 'ai'
          ? generations.length
          : sources.length
      : 0;

  useEffect(() => {
    setTab(initialTab);
    setSelected(initialJobId ? { type: initialTab, id: initialJobId } : null);
  }, [initialTab, initialJobId]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    async function load() {
      const options = { signal: controller.signal };
      const url = `${activeType.endpoint}?page=${page}&pageSize=20`;
      if (tab === 'deliveries') {
        const result = await api<Page<DeliveryRecord>>(url, options);
        if (!controller.signal.aborted) {
          setDeliveries(result.items);
          setTotal(result.total);
          setLoadedPage(pageKey);
        }
      } else if (tab === 'ai') {
        const result = await api<Page<AiGenerationSummary>>(url, options);
        if (!controller.signal.aborted) {
          setGenerations(result.items);
          setTotal(result.total);
          setLoadedPage(pageKey);
        }
      } else {
        const result = await api<Page<SourceJob>>(url, options);
        if (!controller.signal.aborted) {
          setSources(result.items);
          setTotal(result.total);
          setLoadedPage(pageKey);
        }
      }
    }
    void load()
      .catch((failure) => {
        if (!controller.signal.aborted) setError(errorMessage(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [tab, activeType.endpoint, page, pageKey, version]);

  function closeDetail() {
    setSelected(null);
    setVersion((value) => value + 1);
  }

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>任务记录</h1>
          <p className="secondary">按类型查看执行进度、历史结果和需要人工核对的任务。</p>
        </div>
        <Button onClick={() => setVersion((value) => value + 1)} loading={loading}>
          刷新记录
        </Button>
      </div>
      <Tabs.Root
        value={tab}
        onValueChange={(value) => {
          setTab(value as RecordTab);
          setSelected(null);
        }}
      >
        <Tabs.List className="task-record-tabs" aria-label="任务类型">
          {recordTypes.map((item) => (
            <Tabs.Trigger className="task-record-tab" key={item.id} value={item.id}>
              {item.label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value={tab} className="task-record-content">
          {error && (
            <Alert
              type="error"
              message={error}
              action={<Button onClick={() => setVersion((value) => value + 1)}>重新加载</Button>}
            />
          )}
          <div
            className="surface records-surface"
            aria-label={`${activeType.label}记录`}
            aria-busy={loading}
          >
            {loading && count === 0 ? (
              <div className="loading-panel">
                <Spin />
              </div>
            ) : error && count === 0 ? null : count === 0 ? (
              <Empty description={activeType.empty} />
            ) : (
              <div className="records-list">
                <div className="list-column-heading record-columns" aria-hidden="true">
                  <span>{tab === 'deliveries' ? '文章 / 平台账号' : '任务 / 创建时间'}</span>
                  <span>任务状态</span>
                  <span>操作</span>
                </div>
                {tab === 'deliveries' &&
                  deliveries.map((record) => (
                    <button
                      type="button"
                      className="record-row"
                      key={record.id}
                      onClick={() => setSelected({ type: tab, id: record.id })}
                    >
                      <div>
                        <span className="record-title">
                          {record.revision?.title ?? '接口测试草稿'}
                          {record.revision?.version ? ` · v${record.revision.version}` : ''}
                        </span>
                        <span className="secondary">
                          {isZhihuDelivery(record) ? '知乎发表' : '微信草稿'} ·{' '}
                          {record.account?.name ?? '公众号测试'} · {date(record.createdAt)}
                        </span>
                      </div>
                      <div className="record-progress">
                        <StateTag state={record.state} published={isZhihuDelivery(record)} />
                        <span className="secondary">{record.stage}</span>
                      </div>
                      <span className="record-open">查看详情</span>
                    </button>
                  ))}
                {tab === 'ai' &&
                  generations.map((task) => (
                    <button
                      type="button"
                      className="record-row"
                      key={task.id}
                      onClick={() => setSelected({ type: tab, id: task.id })}
                    >
                      <div>
                        <span className="record-title">{generationLabels[task.kind]}</span>
                        <span className="secondary">
                          {task.model} · {protocolLabels[task.protocol]} · {date(task.createdAt)}
                        </span>
                      </div>
                      <div className="record-progress">
                        <GenerationState state={task.state} />
                      </div>
                      <span className="record-open">查看结果</span>
                    </button>
                  ))}
                {tab === 'sources' &&
                  sources.map((task) => (
                    <button
                      type="button"
                      className="record-row"
                      key={task.id}
                      onClick={() => setSelected({ type: tab, id: task.id })}
                    >
                      <div>
                        <span className="record-title">
                          {sourceJobLabels[task.kind]}
                          {task.query || task.url ? ` · ${task.query || task.url}` : ''}
                        </span>
                        <span className="secondary">{date(task.createdAt)}</span>
                      </div>
                      <div className="record-progress">
                        <SourceJobState state={task.state} />
                      </div>
                      <span className="record-open">查看结果</span>
                    </button>
                  ))}
              </div>
            )}
          </div>
          {loadedPage === pageKey && total > 20 && (
            <Pagination
              current={page}
              pageSize={20}
              total={total}
              disabled={loading}
              showSizeChanger={false}
              onChange={(next) => setPages((current) => ({ ...current, [tab]: next }))}
            />
          )}
          <p className="page-footnote">
            切换类型会保留各自页码。查看或刷新记录不会重新执行任务；主题创作任务可在“内容”页的主题面板中继续。
          </p>
        </Tabs.Content>
      </Tabs.Root>
      {selected?.type === 'deliveries' && (
        <Sheet
          open
          title="投递详情"
          footer={null}
          width={680}
          onCancel={closeDetail}
          destroyOnClose
        >
          <DeliveryDetail
            key={selected.id}
            id={selected.id}
            remoteWritesEnabled={remoteWritesEnabled}
          />
        </Sheet>
      )}
      {selected?.type === 'ai' && <GenerationDetail id={selected.id} onClose={closeDetail} />}
      {selected?.type === 'sources' && (
        <SourceJobDetail
          key={selected.id}
          id={selected.id}
          onClose={closeDetail}
          onCollect={onCollectSource}
        />
      )}
    </>
  );
}
