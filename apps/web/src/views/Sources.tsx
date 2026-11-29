import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowClockwise,
  CaretDown,
  CaretRight,
  LinkSimple,
  Plus,
  Rss,
  MagnifyingGlass,
} from '@phosphor-icons/react';
import { Alert, Button, Empty, Input, Modal, Pagination, Sheet, Spin, Tag } from '../components/ui';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu';
import { sourceJobInput } from '@tattoo/contracts';
import type {
  SourceFeed,
  SourceJob,
  SourceJobInput,
  SourceSearchConfig,
  SourceSummary,
} from '@tattoo/contracts';
import { api, ApiError, errorMessage, jsonRequest, requestId } from '../api';
import { date, type Page } from '../ui';
import { SearchSettings } from '../components/sources/SearchSettings';
import { SourceDetail } from '../components/sources/SourceDetail';
import { SourceJobState, sourceJobPending, useSourceJob } from '../components/sources/SourceJob';
import {
  FeedSubscriptionsPanel,
  LinkAcquisitionPanel,
  SearchAcquisitionPanel,
} from '../components/sources/SourceAcquisitionPanels';
import './workspace-tasks.css';
import './sources.css';

const pendingKey = 'tattoo:sources:pending';
const lastJobKey = 'tattoo:sources:last-job';
const lastSearchKey = 'tattoo:sources:last-search';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Panel = 'url' | 'rss' | 'search' | 'config';
type SourceAction =
  | { kind: 'URL'; url: string; origin: 'url' | 'search' }
  | { kind: 'FEED'; feedId: string }
  | { kind: 'SEARCH'; query: string };

function pendingRequest(): SourceJobInput | null {
  try {
    const result = sourceJobInput.safeParse(
      JSON.parse(sessionStorage.getItem(pendingKey) ?? 'null'),
    );
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
function storedJob(key: string): string | null {
  try {
    const id = sessionStorage.getItem(key);
    return id && uuid.test(id) ? id : null;
  } catch {
    return null;
  }
}
function sourceDomain(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return '原文链接';
  }
}

export function Sources({
  onDirtyChange,
  onOpenRecords,
  initialUrl,
}: {
  onDirtyChange: (dirty: boolean) => void;
  onOpenRecords?: (tab: 'sources', jobId?: string) => void;
  initialUrl?: string;
}) {
  const prepared = useRef<SourceJobInput | null>(pendingRequest());
  const submitting = useRef(false);
  const [sources, setSources] = useState<Page<SourceSummary> | null>(null);
  const [feeds, setFeeds] = useState<Page<SourceFeed> | null>(null);
  const [config, setConfig] = useState<SourceSearchConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [feedLoading, setFeedLoading] = useState(false);
  const [feedError, setFeedError] = useState('');
  const [configLoading, setConfigLoading] = useState(false);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [configError, setConfigError] = useState('');
  const [problem, setProblem] = useState<{ kind: SourceJobInput['kind']; message: string } | null>(
    null,
  );
  const [page, setPage] = useState(1);
  const [feedPage, setFeedPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState(
    prepared.current?.kind === 'SEARCH' ? prepared.current.query : '',
  );
  const [submittedQuery, setSubmittedQuery] = useState(query);
  const [sourceUrl, setSourceUrl] = useState(
    initialUrl ?? (prepared.current?.kind === 'URL' ? prepared.current.url : ''),
  );
  const [sourceOrigin, setSourceOrigin] = useState<'url' | 'search'>(initialUrl ? 'search' : 'url');
  const [feedUrl, setFeedUrl] = useState('');
  const [feedTitle, setFeedTitle] = useState('');
  const [addingFeed, setAddingFeed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [detailReturn, setDetailReturn] = useState<Panel | null>(null);
  const [version, setVersion] = useState(0);
  const [panel, setPanel] = useState<Panel | null>(initialUrl ? 'url' : null);
  const [configDirty, setConfigDirty] = useState(false);
  const configDirtyRef = useRef(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [settingsEpoch, setSettingsEpoch] = useState(0);
  const [configSaving, setConfigSaving] = useState(false);
  const [feedToRemove, setFeedToRemove] = useState<SourceFeed | null>(null);
  const panelElement = useRef<HTMLDivElement | null>(null);
  const panelOpener = useRef<HTMLElement | null>(null);
  const openingFromMenu = useRef(false);
  const [mutation, setMutation] = useState(false);
  const [posting, setPosting] = useState(false);
  const [unresolved, setUnresolved] = useState(Boolean(prepared.current));
  const [jobId, setJobId] = useState<string | null>(() => storedJob(lastJobKey));
  const [searchJobId, setSearchJobId] = useState<string | null>(() => storedJob(lastSearchKey));
  const { job, error: jobError, loading: jobLoading, refresh: refreshJob } = useSourceJob(jobId);
  const rememberedSearch = useSourceJob(searchJobId !== jobId ? searchJobId : null);
  const [searchJob, setSearchJob] = useState<SourceJob | null>(null);
  const [collectedUrls, setCollectedUrls] = useState<ReadonlySet<string>>(new Set());
  const lastCompleted = useRef<string | null>(null);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  const markConfigDirty = useCallback((dirty: boolean) => {
    configDirtyRef.current = dirty;
    setConfigDirty(dirty);
  }, []);
  const waitingForJob = Boolean(jobId && (!job || job.id !== jobId));
  const busy =
    posting || unresolved || mutation || waitingForJob || Boolean(job && sourceJobPending(job));
  const dismissJobBlocked =
    posting ||
    unresolved ||
    mutation ||
    Boolean(prepared.current) ||
    Boolean(job && sourceJobPending(job)) ||
    Boolean(waitingForJob && !jobError);
  const searchBlocked =
    (unresolved && prepared.current?.kind === 'SEARCH') ||
    Boolean(job?.kind === 'SEARCH' && sourceJobPending(job));
  const linkDraft =
    Boolean(sourceUrl.trim()) &&
    !(prepared.current?.kind === 'URL' && prepared.current.url === sourceUrl.trim());
  const dirty =
    configDirty ||
    linkDraft ||
    Boolean(feedUrl.trim() || feedTitle.trim()) ||
    (query.trim() !== submittedQuery.trim() &&
      !(prepared.current?.kind === 'SEARCH' && prepared.current.query === query.trim()));

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    void api<Page<SourceSummary>>(
      `/sources?page=${page}&pageSize=10&search=${encodeURIComponent(search)}`,
      { signal: controller.signal },
    )
      .then((result) => {
        if (!controller.signal.aborted) setSources(result);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [page, search, version]);
  useEffect(() => {
    if (panel !== 'rss') return;
    const controller = new AbortController();
    setFeedLoading(true);
    setFeedError('');
    void api<Page<SourceFeed>>(`/sources/feeds?page=${feedPage}&pageSize=5`, {
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) setFeeds(result);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setFeedError(errorMessage(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setFeedLoading(false);
      });
    return () => controller.abort();
  }, [panel, feedPage, version]);
  useEffect(() => {
    if (panel !== 'search' && panel !== 'config') return;
    const controller = new AbortController();
    setConfigLoading(true);
    setConfigError('');
    void api<SourceSearchConfig | null>('/sources/search-config', { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (!configDirtyRef.current)
          setConfig((current) =>
            current && (!result || result.version < current.version) ? current : result,
          );
        setConfigLoaded(true);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setConfigError(errorMessage(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setConfigLoading(false);
      });
    return () => controller.abort();
  }, [panel, version]);
  useEffect(() => {
    if (!initialUrl) return;
    setSourceUrl(initialUrl);
    setSourceOrigin('search');
    setPanel('url');
  }, [initialUrl]);
  useEffect(() => {
    if (!panel) return;
    const frame = requestAnimationFrame(() => {
      const selector =
        panel === 'url'
          ? '#source-url-input'
          : panel === 'search'
            ? '#source-query'
            : panel === 'config'
              ? '#tavily-base-url'
              : 'button';
      panelElement.current?.querySelector<HTMLElement>(selector)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [panel]);
  useEffect(() => {
    const next =
      job?.id === jobId && job.kind === 'SEARCH'
        ? job
        : rememberedSearch.job?.id === searchJobId
          ? rememberedSearch.job
          : null;
    if (!next || next.kind !== 'SEARCH') return;
    setSearchJobId(next.id);
    setSearchJob(next);
    try {
      sessionStorage.setItem(lastSearchKey, next.id);
    } catch {
      /* History remains available. */
    }
  }, [job, jobId, rememberedSearch.job, searchJobId]);
  useEffect(() => {
    if (!job || job.id !== jobId || sourceJobPending(job) || lastCompleted.current === job.id)
      return;
    lastCompleted.current = job.id;
    if (job.kind === 'URL' && job.state === 'SUCCEEDED' && job.url) {
      const url = job.url;
      setCollectedUrls((current) => new Set([...current, url]));
    }
    reload();
  }, [job, jobId, reload]);

  function openPanel(next: Panel, opener?: HTMLElement) {
    if (opener) panelOpener.current = opener;
    setPanel(next);
  }
  function closePanel() {
    if (panel === 'config') {
      if (configSaving) return;
      if (configDirty) setConfirmDiscard(true);
      else setPanel('search');
    } else if (!mutation) setPanel(null);
  }
  async function submit(action?: SourceAction) {
    if (
      submitting.current ||
      mutation ||
      (!prepared.current && (waitingForJob || (job && sourceJobPending(job))))
    )
      return;
    const recovering = Boolean(prepared.current);
    let input = prepared.current;
    if (!input) {
      if (!action) return;
      const parsed = sourceJobInput.safeParse({ ...action, requestKey: requestId() });
      if (!parsed.success) {
        setProblem({
          kind: action.kind,
          message: parsed.error.issues.map((issue) => issue.message).join('；'),
        });
        return;
      }
      input = parsed.data;
    }
    setProblem(null);
    try {
      sessionStorage.setItem(pendingKey, JSON.stringify(input));
    } catch {
      setProblem({
        kind: input.kind,
        message: '浏览器无法保存待确认请求，请允许会话存储后重试。本次未发起采集或搜索。',
      });
      return;
    }
    prepared.current = input;
    submitting.current = true;
    setPosting(true);
    setUnresolved(true);
    try {
      const result = await api<SourceJob>('/sources/jobs', {
        method: 'POST',
        ...jsonRequest(input),
      });
      setJobId(result.id);
      if (input.kind === 'SEARCH') {
        setSubmittedQuery(input.query);
        setSearchJobId(result.id);
        setSearchJob(result);
        setPanel('search');
        try {
          sessionStorage.setItem(lastSearchKey, result.id);
        } catch {
          /* This job also remains in task history. */
        }
      } else if (input.kind === 'URL') {
        if (sourceUrl.trim() === input.url) setSourceUrl('');
        if (input.origin !== 'search' || panel !== 'search') setPanel(null);
      } else setPanel(null);
      try {
        sessionStorage.setItem(lastJobKey, result.id);
        sessionStorage.removeItem(pendingKey);
      } catch {
        /* The persisted nonce still retrieves this exact job after reload. */
      }
      prepared.current = null;
      setUnresolved(false);
      reload();
    } catch (failure) {
      setProblem({ kind: input.kind, message: errorMessage(failure) });
      if (
        !recovering &&
        failure instanceof ApiError &&
        failure.status >= 400 &&
        failure.status < 500
      ) {
        prepared.current = null;
        setUnresolved(false);
        try {
          sessionStorage.removeItem(pendingKey);
        } catch {
          /* A rejected request cannot bill. */
        }
      }
    } finally {
      submitting.current = false;
      setPosting(false);
    }
  }
  async function addFeed() {
    if (busy) return;
    setMutation(true);
    setProblem(null);
    try {
      await api<SourceFeed>('/sources/feeds', {
        method: 'POST',
        ...jsonRequest({ url: feedUrl, title: feedTitle }),
      });
      setFeedUrl('');
      setFeedTitle('');
      setAddingFeed(false);
      setFeedPage(1);
      reload();
    } catch (failure) {
      setProblem({ kind: 'FEED', message: errorMessage(failure) });
    } finally {
      setMutation(false);
    }
  }
  async function removeFeed(feed: SourceFeed) {
    if (busy) return;
    setMutation(true);
    setProblem(null);
    try {
      await api(`/sources/feeds/${feed.id}`, { method: 'DELETE' });
      setFeedToRemove(null);
      setFeedPage(1);
      reload();
    } catch (failure) {
      setProblem({ kind: 'FEED', message: errorMessage(failure) });
    } finally {
      setMutation(false);
    }
  }
  const panelTitle =
    panel === 'url'
      ? '链接采集'
      : panel === 'rss'
        ? 'RSS 订阅'
        : panel === 'search'
          ? '网络搜索'
          : '搜索设置';

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>资料</h1>
          <p className="secondary">保存参考内容，写作时随时选用。</p>
        </div>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              type="primary"
              icon={<Plus aria-hidden />}
              onClick={(event) => {
                panelOpener.current = event.currentTarget;
              }}
            >
              获取资料 <CaretDown aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="source-acquire-menu"
            align="end"
            onCloseAutoFocus={(event) => {
              if (openingFromMenu.current) {
                event.preventDefault();
                openingFromMenu.current = false;
              }
            }}
          >
            <DropdownMenuItem
              onSelect={() => {
                openingFromMenu.current = true;
                openPanel('url');
              }}
            >
              <LinkSimple aria-hidden />
              链接采集
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                openingFromMenu.current = true;
                openPanel('rss');
              }}
            >
              <Rss aria-hidden />
              RSS 订阅
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                openingFromMenu.current = true;
                openPanel('search');
              }}
            >
              <MagnifyingGlass aria-hidden />
              网络搜索
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {unresolved && (
        <Alert
          type="warning"
          showIcon
          message={`上次${prepared.current?.kind === 'SEARCH' ? '搜索' : '采集'}请求尚未确认。先取回同一任务，避免重复提交。`}
          action={
            <Button onClick={() => void submit()} loading={posting} aria-label="获取本次资料任务">
              获取本次资料任务
            </Button>
          }
        />
      )}
      {!panel && problem && <Alert type="error" showIcon message={problem.message} />}
      <section
        className="surface source-panel source-library"
        aria-label="已保存资料"
        aria-busy={loading}
      >
        <div className="source-heading source-library-heading">
          <h2>资料库{sources && <span className="list-count">{sources.total}</span>}</h2>
          {onOpenRecords && (
            <Button type="link" onClick={() => onOpenRecords('sources')}>
              采集与搜索记录
            </Button>
          )}
        </div>
        <div className="source-library-toolbar">
          <Input.Search
            aria-label="搜索已保存资料"
            placeholder="查找已保存的标题或内容"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            onSearch={() => {
              setSearch(searchInput.trim());
              setPage(1);
            }}
            enterButton="查找"
            maxLength={200}
          />
          <Button
            type="text"
            onClick={reload}
            loading={loading}
            aria-label="刷新资料页面"
            icon={<ArrowClockwise aria-hidden />}
          >
            刷新
          </Button>
        </div>
        {loadError && (
          <Alert
            type="error"
            showIcon
            message={loadError}
            action={<Button onClick={reload}>重新加载资料</Button>}
          />
        )}
        {!sources && loading && <Spin />}
        {!loading && !loadError && sources?.items.length === 0 && (
          <Empty description={search ? '没有找到匹配的资料' : '还没有保存资料'}>
            {search ? (
              <Button
                onClick={() => {
                  setSearchInput('');
                  setSearch('');
                  setPage(1);
                }}
              >
                清除查找条件
              </Button>
            ) : (
              <Button onClick={(event) => openPanel('url', event.currentTarget)}>
                获取第一份资料
              </Button>
            )}
          </Empty>
        )}
        {sources?.items.map((source) => (
          <button
            className="source-saved-row"
            type="button"
            key={source.id}
            onClick={() => {
              setDetailReturn(null);
              setSelected(source.id);
            }}
          >
            <span className="source-kind-icon" aria-hidden>
              {source.contentKind === 'feed' ? <Rss /> : <LinkSimple />}
            </span>
            <span className="source-row-content">
              <strong>{source.title || sourceDomain(source.url)}</strong>
              <span className="secondary">
                {sourceDomain(source.url)} · {source.textLength.toLocaleString()} 字符 ·{' '}
                {date(source.fetchedAt)}
              </span>
            </span>
            <Tag>{source.contentKind === 'feed' ? 'RSS 文字' : '网页正文'}</Tag>
            <CaretRight className="source-row-chevron" aria-hidden />
          </button>
        ))}
        {sources && sources.total > 10 && (
          <Pagination
            current={page}
            pageSize={10}
            total={sources.total}
            onChange={setPage}
            showSizeChanger={false}
          />
        )}
      </section>
      {(jobId || unresolved) && (
        <section className="task-feedback" aria-label="资料获取状态">
          <div className="task-feedback-summary" role="status">
            <span className="secondary">最近获取</span>
            {jobError ? (
              <span>获取状态暂时无法读取</span>
            ) : jobLoading && !job ? (
              <Spin size="small" />
            ) : job ? (
              <SourceJobState state={job.state} />
            ) : (
              <span>请求待确认</span>
            )}
          </div>
          <div className="task-feedback-actions">
            {jobError && (
              <Button type="link" onClick={refreshJob}>
                重新读取状态
              </Button>
            )}
            {(searchJobId || job?.kind === 'SEARCH') && (
              <Button type="link" onClick={(event) => openPanel('search', event.currentTarget)}>
                查看搜索结果
              </Button>
            )}
            {jobId && onOpenRecords && (
              <Button type="link" onClick={() => onOpenRecords('sources', jobId)}>
                查看任务详情
              </Button>
            )}
            <Button
              type="link"
              disabled={dismissJobBlocked}
              onClick={() => {
                setJobId(null);
                try {
                  sessionStorage.removeItem(lastJobKey);
                } catch {
                  /* History remains available. */
                }
              }}
            >
              收起状态
            </Button>
          </div>
        </section>
      )}
      <Sheet
        open={Boolean(panel)}
        title={panelTitle}
        width={panel === 'rss' || panel === 'search' ? 720 : 600}
        footer={null}
        onCancel={closePanel}
        closable={!(panel === 'config' && configSaving) && !mutation}
        returnFocusRef={panelOpener}
      >
        <div ref={panelElement}>
          {panel === 'url' && (
            <LinkAcquisitionPanel
              url={sourceUrl}
              onUrlChange={(value) => {
                setSourceUrl(value);
                setSourceOrigin('url');
              }}
              busy={busy}
              posting={posting}
              error={problem?.kind === 'URL' ? problem.message : ''}
              onSubmit={() => void submit({ kind: 'URL', url: sourceUrl, origin: sourceOrigin })}
            />
          )}
          {panel === 'rss' && (
            <FeedSubscriptionsPanel
              feeds={feeds}
              loading={feedLoading}
              error={feedError}
              mutationError={problem?.kind === 'FEED' ? problem.message : ''}
              busy={busy}
              mutating={mutation}
              page={feedPage}
              onPageChange={setFeedPage}
              onReload={reload}
              adding={addingFeed}
              onAddingChange={setAddingFeed}
              url={feedUrl}
              title={feedTitle}
              onUrlChange={setFeedUrl}
              onTitleChange={setFeedTitle}
              onAdd={() => void addFeed()}
              onPull={(feed) => void submit({ kind: 'FEED', feedId: feed.id })}
              onRemove={setFeedToRemove}
            />
          )}
          {panel === 'search' && (
            <SearchAcquisitionPanel
              query={query}
              onQueryChange={setQuery}
              canSearch={
                !busy &&
                configLoaded &&
                !configLoading &&
                !configError &&
                Boolean(config?.hasApiKey) &&
                !configDirty &&
                Boolean(query.trim())
              }
              busy={busy}
              searching={posting && prepared.current?.kind === 'SEARCH'}
              config={config}
              configLoading={configLoading}
              configError={configError}
              onReloadConfig={reload}
              onOpenSettings={() => setPanel('config')}
              onSearch={() => void submit({ kind: 'SEARCH', query })}
              error={problem && problem.kind !== 'FEED' ? problem.message : ''}
              job={searchJob}
              jobError={searchJobId === jobId ? jobError : rememberedSearch.error}
              onRefreshJob={searchJobId === jobId ? refreshJob : rememberedSearch.refresh}
              onCollect={(url) => void submit({ kind: 'URL', url, origin: 'search' })}
              onViewSource={(id) => {
                setDetailReturn('search');
                setPanel(null);
                setSelected(id);
              }}
              collectedUrls={collectedUrls}
              collectionJob={job?.id === jobId && job.kind === 'URL' ? job : null}
            />
          )}
          {panel === 'config' && (
            <>
              {configLoading && !configLoaded && <Spin />}
              {configError && (
                <Alert
                  type="error"
                  message={configError}
                  action={<Button onClick={reload}>重新加载配置</Button>}
                />
              )}
              {configLoaded && (
                <SearchSettings
                  key={`${config?.version ?? 0}-${settingsEpoch}`}
                  config={config}
                  blocked={
                    Boolean(searchBlocked) || posting || configLoading || Boolean(configError)
                  }
                  blockedReason={
                    configLoading
                      ? '正在读取搜索配置，读取完成后可保存。'
                      : configError
                        ? '搜索配置读取失败，请重新加载后再保存。'
                        : undefined
                  }
                  onDirty={markConfigDirty}
                  onSaved={setConfig}
                  onPendingChange={setConfigSaving}
                />
              )}
              <div className="modal-actions">
                <Button onClick={closePanel} disabled={configSaving}>
                  返回网络搜索
                </Button>
              </div>
            </>
          )}
          {panel === 'search' && (
            <p className="form-note source-draft-note">收起面板会保留本页输入。</p>
          )}
          {unresolved && !posting && (
            <Button onClick={() => void submit()} aria-label="获取本次资料任务">
              取回本次请求
            </Button>
          )}
        </div>
      </Sheet>
      <Modal
        open={confirmDiscard}
        title="放弃未保存的搜索配置？"
        width={440}
        okText="放弃修改"
        cancelText="继续编辑"
        onCancel={() => setConfirmDiscard(false)}
        onOk={() => {
          markConfigDirty(false);
          setSettingsEpoch((value) => value + 1);
          setConfirmDiscard(false);
          setPanel('search');
        }}
      >
        <p>尚未保存的服务地址和密钥修改会被丢弃。</p>
      </Modal>
      <Modal
        open={Boolean(feedToRemove)}
        title="取消 RSS 订阅？"
        width={440}
        okText="取消订阅"
        cancelText="保留订阅"
        confirmLoading={mutation}
        closable={!mutation}
        onCancel={() => setFeedToRemove(null)}
        onOk={() => feedToRemove && void removeFeed(feedToRemove)}
      >
        <p>已经保存的资料和历史任务会保留。</p>
        {problem?.kind === 'FEED' && <Alert type="error" message={problem.message} />}
      </Modal>
      {selected && (
        <SourceDetail
          id={selected}
          version={version}
          disabled={busy}
          onCollect={(url) => {
            setSelected(null);
            void submit({ kind: 'URL', url, origin: 'url' });
          }}
          onClose={() => {
            setSelected(null);
            if (detailReturn) setPanel(detailReturn);
          }}
        />
      )}
    </>
  );
}
