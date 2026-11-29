import { ArrowClockwise, MagnifyingGlass, Plus, WarningCircle } from '@phosphor-icons/react';
import type { SourceFeed, SourceJob, SourceSearchConfig } from '@tattoo/contracts';
import { Alert, Button, Empty, Input, Pagination, Spin } from '../ui';
import { date, type Page } from '../../ui';
import { SourceLink } from './SourceDetail';
import { SourceJobContent, SourceJobState, sourceJobPending } from './SourceJob';

export function LinkAcquisitionPanel({
  url,
  onUrlChange,
  busy,
  posting,
  error,
  onSubmit,
}: {
  url: string;
  onUrlChange: (value: string) => void;
  busy: boolean;
  posting: boolean;
  error: string;
  onSubmit: () => void;
}) {
  return (
    <section className="source-acquisition-panel" aria-label="链接采集">
      <p className="secondary source-panel-intro">输入公开文章链接，将标题和正文保存到资料库。</p>
      <form
        className="workspace-form source-link-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || posting) return;
          onSubmit();
        }}
      >
        <div className="form-field">
          <label htmlFor="source-url-input">原文链接</label>
          <Input
            id="source-url-input"
            type="url"
            required
            disabled={busy}
            placeholder="https://example.com/article"
            maxLength={4000}
            value={url}
            onChange={(event) => onUrlChange(event.target.value)}
            aria-describedby="source-url-help"
          />
          <p id="source-url-help" className="form-note source-form-hint">
            登录后可见、付费或依赖脚本的页面可能无法获取。
          </p>
        </div>
        {error && <Alert type="error" showIcon message={error} />}
        <div className="source-form-actions">
          <Button
            htmlType="submit"
            type="primary"
            aria-label="采集链接"
            disabled={busy || !url.trim()}
            loading={posting}
          >
            采集链接
          </Button>
          <span className="form-note">收起后会保留输入。</span>
        </div>
      </form>
    </section>
  );
}

export function FeedSubscriptionsPanel({
  feeds,
  loading,
  error,
  mutationError,
  busy,
  mutating,
  page,
  onPageChange,
  onReload,
  adding,
  onAddingChange,
  url,
  title,
  onUrlChange,
  onTitleChange,
  onAdd,
  onPull,
  onRemove,
}: {
  feeds: Page<SourceFeed> | null;
  loading: boolean;
  error: string;
  mutationError: string;
  busy: boolean;
  mutating: boolean;
  page: number;
  onPageChange: (value: number) => void;
  onReload: () => void;
  adding: boolean;
  onAddingChange: (value: boolean) => void;
  url: string;
  title: string;
  onUrlChange: (value: string) => void;
  onTitleChange: (value: string) => void;
  onAdd: () => void;
  onPull: (feed: SourceFeed) => void;
  onRemove: (feed: SourceFeed) => void;
}) {
  return (
    <section
      className="source-acquisition-panel source-subscriptions"
      aria-label="RSS 订阅"
      aria-busy={loading || mutating}
    >
      <p className="secondary source-panel-intro">
        选择订阅并点击“拉取”，将最新文字保存到资料库。订阅不会自动更新。
      </p>
      <div className="source-panel-section-heading">
        <h2>订阅源{feeds && <span className="list-count">{feeds.total}</span>}</h2>
        <Button
          icon={<Plus aria-hidden />}
          onClick={() => onAddingChange(!adding)}
          aria-expanded={adding}
          aria-controls="source-feed-create"
        >
          {adding ? '收起添加表单' : '添加 RSS 订阅'}
        </Button>
      </div>
      {adding && (
        <form
          id="source-feed-create"
          className="workspace-form source-feed-create"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || mutating) return;
            onAdd();
          }}
        >
          <div className="form-field">
            <label htmlFor="source-feed-url">RSS 地址</label>
            <Input
              id="source-feed-url"
              type="url"
              required
              disabled={busy || mutating}
              maxLength={4000}
              placeholder="https://example.com/feed.xml"
              value={url}
              onChange={(event) => onUrlChange(event.target.value)}
            />
          </div>
          <div className="form-field">
            <label htmlFor="source-feed-title">订阅名称（可选）</label>
            <Input
              id="source-feed-title"
              maxLength={200}
              disabled={busy || mutating}
              value={title}
              onChange={(event) => onTitleChange(event.target.value)}
            />
          </div>
          <div className="source-form-actions">
            <Button
              htmlType="submit"
              type="primary"
              loading={mutating}
              disabled={busy || mutating || !url.trim()}
              aria-label="添加订阅"
            >
              添加订阅
            </Button>
            <span className="form-note">收起后会保留输入。</span>
          </div>
        </form>
      )}
      {error && (
        <Alert
          type="error"
          showIcon
          message={error}
          action={<Button onClick={onReload}>重新加载订阅</Button>}
        />
      )}
      {mutationError && <Alert type="error" showIcon message={mutationError} />}
      {loading && !feeds && (
        <div className="source-panel-loading" role="status">
          <Spin size="small" />
          <span className="secondary">正在读取订阅…</span>
        </div>
      )}
      {!loading && !error && feeds?.items.length === 0 && (
        <Empty description="还没有 RSS 订阅">
          <p className="secondary">添加常读网站的 RSS / Atom 地址，再按需拉取。</p>
        </Empty>
      )}
      <div className="source-subscription-list">
        {feeds?.items.map((feed) => (
          <article className="source-subscription-row" key={feed.id}>
            <div className="source-subscription-copy">
              <h3>{feed.title || feed.url}</h3>
              <SourceLink url={feed.url} />
              <p className="secondary">
                {feed.lastFetchedAt ? `上次拉取：${date(feed.lastFetchedAt)}` : '尚未拉取'}
              </p>
              {feed.lastError && (
                <p className="source-subscription-error">
                  <WarningCircle size={16} aria-hidden />
                  <span>{feed.lastError}</span>
                </p>
              )}
            </div>
            <div className="source-subscription-actions">
              <Button
                disabled={busy || mutating}
                onClick={() => onPull(feed)}
                aria-label={`拉取订阅：${feed.title || feed.url}`}
                icon={<ArrowClockwise aria-hidden />}
              >
                拉取
              </Button>
              <Button
                type="text"
                disabled={busy || mutating}
                onClick={() => onRemove(feed)}
                aria-label={`取消订阅：${feed.title || feed.url}`}
              >
                取消订阅
              </Button>
            </div>
          </article>
        ))}
      </div>
      {feeds && feeds.total > 5 && (
        <Pagination
          current={page}
          pageSize={5}
          total={feeds.total}
          onChange={onPageChange}
          disabled={loading}
          showSizeChanger={false}
        />
      )}
    </section>
  );
}

export function SearchAcquisitionPanel({
  query,
  onQueryChange,
  canSearch,
  busy,
  searching,
  config,
  configLoading,
  configError,
  onReloadConfig,
  onOpenSettings,
  onSearch,
  error,
  job,
  jobError,
  onRefreshJob,
  onCollect,
  onViewSource,
  collectedUrls,
  collectionJob,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  canSearch: boolean;
  busy: boolean;
  searching: boolean;
  config: SourceSearchConfig | null;
  configLoading: boolean;
  configError: string;
  onReloadConfig: () => void;
  onOpenSettings: () => void;
  onSearch: () => void;
  error: string;
  job: SourceJob | null;
  jobError: string;
  onRefreshJob: () => void;
  onCollect: (url: string) => void;
  onViewSource: (id: string) => void;
  collectedUrls: ReadonlySet<string>;
  collectionJob?: SourceJob | null;
}) {
  const currentSearch = job?.kind === 'SEARCH' ? job : null;
  const collectedSourceId = collectionJob?.result?.sourceIds[0];
  const configured = Boolean(config?.hasApiKey);
  return (
    <section className="source-acquisition-panel source-search-panel" aria-label="搜索资料">
      <p className="secondary source-panel-intro">
        在网上查找参考资料，再选择需要的结果保存到资料库。
      </p>
      {configLoading && (
        <div className="source-panel-loading" role="status">
          <Spin size="small" />
          <span className="secondary">正在读取搜索配置…</span>
        </div>
      )}
      {configError && (
        <Alert
          type="error"
          showIcon
          message={configError}
          action={<Button onClick={onReloadConfig}>重新加载配置</Button>}
        />
      )}
      {!configLoading && !configError && !configured && (
        <div className="source-search-setup">
          <div>
            <strong>先连接搜索服务</strong>
            <p className="secondary">配置 Tavily 后即可搜索，不影响链接采集和 RSS 拉取。</p>
          </div>
          <Button onClick={onOpenSettings}>搜索设置</Button>
        </div>
      )}
      <form
        className="workspace-form source-search-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || !canSearch || !query.trim()) return;
          onSearch();
        }}
      >
        <div className="form-field">
          <label htmlFor="source-query">搜索词</label>
          <Input.TextArea
            id="source-query"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="例如：近一周 AI 编程工具的进展"
            rows={3}
            maxLength={1000}
            disabled={busy}
            aria-describedby="source-search-help"
          />
        </div>
        {error && <Alert type="error" showIcon message={error} />}
        <div className="source-form-actions">
          <Button
            type="primary"
            htmlType="submit"
            aria-label="搜索 Tavily"
            disabled={busy || !canSearch || !query.trim()}
            loading={searching}
            icon={<MagnifyingGlass aria-hidden />}
          >
            搜索资料
          </Button>
          {configured && (
            <Button type="link" onClick={onOpenSettings}>
              搜索设置
            </Button>
          )}
        </div>
        <p id="source-search-help" className="form-note source-form-hint">
          搜索会调用 Tavily，可能产生服务费用。不会自动重新执行。
        </p>
      </form>
      {collectionJob && (
        <div className="source-collection-feedback" aria-label="原文采集状态">
          <div className="source-form-actions" role="status">
            <span>原文采集</span>
            <SourceJobState state={collectionJob.state} />
            {sourceJobPending(collectionJob) && (
              <span className="secondary">完成后会保存到资料库。</span>
            )}
            {collectionJob.state === 'SUCCEEDED' && collectedSourceId && (
              <Button type="link" onClick={() => onViewSource(collectedSourceId)}>
                查看已保存资料
              </Button>
            )}
          </div>
          {collectionJob.error && (
            <Alert
              type={collectionJob.state === 'UNCERTAIN' ? 'warning' : 'error'}
              showIcon
              message={collectionJob.error}
            />
          )}
        </div>
      )}
      {(currentSearch || jobError) && (
        <section className="source-current-search" aria-label="当前搜索结果">
          <div className="source-panel-section-heading">
            <h2>本次搜索</h2>
            {currentSearch && <SourceJobState state={currentSearch.state} />}
          </div>
          {jobError && (
            <Alert
              type="error"
              showIcon
              message={jobError}
              action={<Button onClick={onRefreshJob}>重新读取搜索结果</Button>}
            />
          )}
          {Boolean(currentSearch?.result?.items.length) && (
            <p className="form-note source-search-result-note">
              搜索候选尚未保存。点击“采集这条资料”才会获取原文并保存。
            </p>
          )}
          {currentSearch && (
            <SourceJobContent
              job={currentSearch}
              disabled={busy}
              onCollect={onCollect}
              onViewSource={onViewSource}
              collectedUrls={collectedUrls}
            />
          )}
        </section>
      )}
    </section>
  );
}
