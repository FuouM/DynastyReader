/**
 * Solid Cache Management view. Port of `ui-cache.ts`:
 *  - overview storage stats grid (disk, pages, chapters, works)
 *  - database stats grid (file size, row counts) with wipe/backup
 *  - global maintenance buttons (clear all / pages-only / covers-only)
 *  - granular cached-works list with filter + sort and per-series delete
 */

import { createEffect, createSignal, onSettled, For, Show } from "solid-js";
import { createAsyncResource } from "../lib/async-resource";
import { setSessionTab } from "../stores/router";
import { setActions, showBanner } from "../stores/topbar";
import { downloadingChapterPermalinks } from "../stores/download";
import { formatBytes, errorMessage } from "../utils/formatting";
import { t, getRandomLoadingMessage } from "../i18n";
import { getSessionTraffic, subscribeSessionTraffic, resetLifetimeTraffic, type SessionTraffic } from "../api/traffic";
import { getCacheOverviewStats } from "../db/cache.repo";
import { enrichCachedChapters } from "../db/cache-aggregate";
import { getDbStats, type DbStats } from "../db/db.manage";
import { activeProvider } from "../stores/provider";
import { getProvider, clearCachedChapters } from "../providers";
import { getMangaDexDbStats } from "../providers/mangadex/db/stats";
import { getMangaDexCacheStats } from "../providers/mangadex/db/cache.repo";
import type { CacheOverviewStats } from "../types/db";
import { SeriesDownloadedCard } from "../browse/downloads/SeriesDownloadedCard";
import { OrphanDownloadedCard } from "../browse/downloads/OrphanDownloadedCard";
import { DownloadedToolbar, DownloadedLegend } from "../browse/downloads/DownloadedToolbar";
import { useDownloadedList, type DownloadedList } from "../browse/downloads/useDownloadedList";
import type { DownloadedSeriesGroup, ProcessedCachedChapter } from "../browse/downloads/types";
import { Pager } from "../components/Pager";
import { EmptyState, Loading, ErrorRetryRow, GroupBox, ConfirmDeleteButton, IconText, Button, StatCard, Icon } from "soulwindow/solid";
import { BackRefreshActions } from "../components/ActionButtons";
import { useCacheActions } from "./useCacheActions";
import { CacheCeilingGroupBox } from "./CacheCeilingGroupBox";
import {
  ChartIcon,
  ToolIcon,
  TrashIcon,
  ImageIcon,
  StorageIcon,
  RefreshIcon,
  DatabaseIcon,
  TrafficIcon,
} from "../components/icons";
import { IntegrityModal } from "./IntegrityModal";

export function CacheView() {
  const [traffic, setTraffic] = createSignal<SessionTraffic>(getSessionTraffic());
  // The subscription reports the current value at once, so it starts after setup (writes are
  // not allowed during it).
  onSettled(() => subscribeSessionTraffic((t) => setTraffic(t)));

  const [data, { refetch }] = createAsyncResource(activeProvider, async (provider) => {
    const adapter = getProvider(provider);
    if (provider === "mangadex") {
      const [mdxStats, dbStats, rows] = await Promise.all([
        getMangaDexCacheStats(),
        getMangaDexDbStats(),
        adapter.getDownloadedChapterRows(),
      ]);
      const stats: CacheOverviewStats = {
        totalCachedPages: mdxStats.pageCount,
        totalCachedChapters: mdxStats.chapterCount,
        totalSizeBytes: mdxStats.totalBytes,
        totalMetadataEntries: dbStats.counts.cachedMetadata,
      };
      const enriched = await enrichCachedChapters(rows);
      return { stats, dbStats, rows, ...enriched };
    }

    const [stats, dbStats, rows] = await Promise.all([
      getCacheOverviewStats(),
      getDbStats(),
      adapter.getDownloadedChapterRows(),
    ]);

    const enriched = await enrichCachedChapters(rows);
    return { stats, dbStats, rows, ...enriched };
  });

  const list = useDownloadedList(data, {
    sortKey: "ds_cache_sort_mode",
    defaultSort: "size-desc",
  });

  const cacheActions = useCacheActions(refetch);
  const purgeAll = async (): Promise<void> => {
    const provider = activeProvider();
    if (provider === "mangadex") {
      await getProvider("mangadex").purgeCache();
      showBanner(t("cache.mdxCachePurgedBanner"));
      void refetch();
    } else {
      await cacheActions.purgeAll();
    }
  };
  const purgePages = async (): Promise<void> => {
    const provider = activeProvider();
    if (provider === "mangadex") {
      await getProvider("mangadex").purgeCache();
      showBanner(t("cache.mdxPagesPurgedBanner"));
      void refetch();
    } else {
      await cacheActions.purgePages();
    }
  };
  const { purgeCovers, wipeDb, backupDb, restoreFromPicker } = cacheActions;

  // Chapters with an in-flight download must not be purged: the queue keeps
  // writing pages after the deletion query, leaving stale DB rows (D-M3).
  const isChapterDownloading = (cp: string): boolean => downloadingChapterPermalinks().has(cp);

  const deleteSeries = async (group: DownloadedSeriesGroup): Promise<void> => {
    const perms = group.chapters
      .map((c) => c.chapterPermalink)
      .filter((cp) => !isChapterDownloading(cp));
    if (perms.length === 0) return;
    await clearCachedChapters(perms);
    setSessionTab((cur) => {
      const chPerm = cur?.route.chapterPermalink;
      return cur?.route.seriesPermalink === group.seriesPermalink || (chPerm && perms.includes(chPerm)) ? null : cur;
    });
    showBanner(t("cache.deletedWorkSuccess", { name: group.seriesName || group.seriesPermalink }));
    void refetch();
  };

  const deleteChapter = async (chapterPermalink: string): Promise<void> => {
    if (isChapterDownloading(chapterPermalink)) return;
    await clearCachedChapters([chapterPermalink]);
    setSessionTab((cur) => (cur?.route.chapterPermalink === chapterPermalink ? null : cur));
    showBanner(t("cache.chapterClearedBanner"));
    void refetch();
  };

  const deleteAllOrphans = async (orphans: ProcessedCachedChapter[]): Promise<void> => {
    const perms = orphans.map((o) => o.chapterPermalink).filter((cp) => !isChapterDownloading(cp));
    if (perms.length === 0) return;
    await clearCachedChapters(perms);
    setSessionTab((cur) => {
      const chPerm = cur?.route.chapterPermalink;
      return chPerm && perms.includes(chPerm) ? null : cur;
    });
    showBanner(t("cache.orphansClearedBanner"));
    void refetch();
  };

  // Publish the Back + Refresh top-bar actions once data is ready.
  createEffect(
    () => data() !== undefined,
    (ready) => {
      if (!ready) return;
      setActions(() => (
        <BackRefreshActions
          backToLibraryLabel={t("cache.backToLibrary")}
          onRefresh={() => void refetch()}
        />
      ));
    },
  );

  return (
    <div
      id="ds-cache-view-container"
      class="ds-cache-view"
    >
      <Show when={data.loading && data() === undefined}>
        <Loading message={getRandomLoadingMessage()} />
      </Show>

      <Show when={data.error !== undefined}>
        <ErrorRetryRow
          message={t("cache.statsLoadError", { msg: errorMessage(data.error) })}
          onRetry={() => void refetch()}
        />
      </Show>

      <Show when={data() !== undefined && data.error === undefined}>
        <CacheBody
          stats={data()!.stats}
          dbStats={data()!.dbStats}
          list={list}
          traffic={traffic}
          hasRows={data()!.rows.length > 0}
          onPage={(p) => {
            list.setCurrentPage(p);
            const container = document.getElementById("ds-cache-view-container");
            if (container) container.scrollTop = 0;
          }}
          purgeAll={purgeAll}
          purgePages={purgePages}
          purgeCovers={purgeCovers}
          wipeDb={wipeDb}
          backupDb={backupDb}
          restoreFromPicker={restoreFromPicker}
          deleteSeries={deleteSeries}
          deleteChapter={deleteChapter}
          deleteAllOrphans={deleteAllOrphans}
          isChapterDownloading={isChapterDownloading}
          onPruned={() => void refetch()}
        />
      </Show>
    </div>
  );
}

function CacheBody(props: {
  stats: CacheOverviewStats;
  dbStats: DbStats;
  list: DownloadedList;
  traffic: () => SessionTraffic;
  hasRows: boolean;
  onPage: (page: number) => void;
  purgeAll: () => Promise<void>;
  purgePages: () => Promise<void>;
  purgeCovers: () => Promise<void>;
  wipeDb: () => Promise<void>;
  backupDb: () => Promise<void>;
  restoreFromPicker: () => Promise<void>;
  deleteSeries: (group: DownloadedSeriesGroup) => Promise<void>;
  deleteChapter: (chapterPermalink: string) => Promise<void>;
  deleteAllOrphans: (orphans: ProcessedCachedChapter[]) => Promise<void>;
  isChapterDownloading: (chapterPermalink: string) => boolean;
  onPruned: () => void;
}) {
  const [integrityOpen, setIntegrityOpen] = createSignal(false);
  const list = props.list;
  /** Series groups, plus one for the standalone-chapters card. */
  const totalWorks = () => list.grouped().groups.length + (list.grouped().orphans.length > 0 ? 1 : 0);

  return (
    <>
      <GroupBox title={<IconText icon={<ChartIcon />}>{t("cache.overviewTitle")}</IconText>}>
        <div class="ds-stats-grid ds-stats-grid--4">
          <StatCard value={formatBytes(props.stats.totalSizeBytes)} label={t("cache.diskFootprint")} />
          <StatCard
            value={props.stats.totalCachedPages}
            label={props.stats.totalCachedPages === 1 ? t("cache.pagesCachedSingle") : t("cache.pagesCached")}
          />
          <StatCard
            value={props.stats.totalCachedChapters}
            label={props.stats.totalCachedChapters === 1 ? t("cache.chaptersCachedSingle") : t("cache.chaptersCached")}
          />
          <StatCard
            value={totalWorks()}
            label={totalWorks() === 1 ? t("cache.seriesCachedSingle") : t("cache.seriesCached")}
          />
        </div>
      </GroupBox>

      <CacheCeilingGroupBox
        totalSizeBytes={props.stats.totalSizeBytes}
        onPruned={props.onPruned}
      />

      <GroupBox title={<IconText icon={<DatabaseIcon />}>{t("cache.dbStatsTitle")}</IconText>}>
        <div class="ds-stats-grid ds-stats-grid--4">
          <StatCard value={formatBytes(props.dbStats.file.totalSizeBytes)} label={t("cache.dbSizeTotal")} />
          <StatCard value={formatBytes(props.dbStats.file.dbSizeBytes)} label={t("cache.dbFile")} />
          <StatCard value={props.dbStats.totalRows} label={t("cache.totalRecords")} />
          <StatCard value={formatBytes(props.dbStats.file.walSizeBytes)} label={t("cache.walSize")} />
        </div>
        <div class="ds-db-details">
          <span>{t("cache.followedSeriesCount")} <strong>{props.dbStats.counts.followedSeries}</strong></span>
          <span>{t("cache.readingProgressCount")} <strong>{props.dbStats.counts.readingProgress}</strong></span>
          <span>{t("cache.historyCount")} <strong>{props.dbStats.counts.readingHistory}</strong></span>
          <span>{t("cache.bookmarksCount")} <strong>{props.dbStats.counts.bookmarks}</strong></span>
          <span>{t("cache.collectionsCount")} <strong>{props.dbStats.counts.collections}</strong> {t("cache.collectionItemsSuffix", { count: props.dbStats.counts.collectionItems })}</span>
          <span>{t("cache.cachedPagesCount")} <strong>{props.dbStats.counts.cachedPages}</strong></span>
          <span>{t("cache.cachedMetadataCount")} <strong>{props.dbStats.counts.cachedMetadata}</strong></span>
          <span>{t("cache.directoryEntriesCount")} <strong>{props.dbStats.counts.directoryEntries}</strong></span>
          <span>{t("cache.tagBlacklistCount")} <strong>{props.dbStats.counts.tagBlacklist}</strong></span>
          <span>{t("cache.seriesBlacklistCount")} <strong>{props.dbStats.counts.seriesBlacklist}</strong></span>
        </div>
        <div class="ds-cache-actions ds-cache-actions--mt">
          <Button icon={<DatabaseIcon />} text={t("cache.dbBackup")} title={t("cache.dbBackupTooltip")} onClick={() => void props.backupDb()} />
          <Button icon={<RefreshIcon />} text={t("cache.dbRestore")} title={t("cache.dbRestoreTooltip")} onClick={() => void props.restoreFromPicker()} />
          <ConfirmDeleteButton
            icon={<TrashIcon />}
            text={t("cache.dbWipe")}
            title={t("cache.dbWipeTooltip")}
            onConfirm={props.wipeDb}
          />
        </div>
      </GroupBox>
      <GroupBox title={<IconText icon={<TrafficIcon />}>{t("cache.trafficTitle")}</IconText>}>
        <div class="ds-stats-grid ds-stats-grid--4">
          <StatCard value={formatBytes(props.traffic().bytesDownloaded)} label={t("cache.sessionDownloaded", { count: props.traffic().networkRequests })} />
          <StatCard value={formatBytes(props.traffic().bytesSaved)} label={t("cache.sessionSaved", { count: props.traffic().cacheHits })} />
          <StatCard value={formatBytes(props.traffic().lifetime.bytesDownloaded)} label={t("cache.lifetimeDownloaded", { count: props.traffic().lifetime.networkRequests })} />
          <StatCard value={formatBytes(props.traffic().lifetime.bytesSaved)} label={t("cache.lifetimeSaved", { count: props.traffic().lifetime.cacheHits })} />
        </div>
        <div class="ds-cache-actions ds-cache-actions--mt">
          <ConfirmDeleteButton
            icon={<TrashIcon />}
            text={t("cache.resetLifetimeStatsButton")}
            title={t("cache.resetLifetimeStatsTooltip")}
            onConfirm={() => {
              resetLifetimeTraffic();
              showBanner(t("cache.resetLifetimeStatsSuccess"));
            }}
          />
        </div>
      </GroupBox>
      <GroupBox title={<IconText icon={<ToolIcon />}>{t("cache.maintenanceTitle")}</IconText>}>
        <div class="ds-cache-actions">
          <ConfirmDeleteButton
            icon={<TrashIcon />}
            text={t("cache.clearAll")}
            title={t("cache.clearAllTooltip")}
            onConfirm={props.purgeAll}
          />
          <ConfirmDeleteButton
            icon={<ImageIcon />}
            text={t("cache.clearPagesOnly")}
            title={t("cache.clearPagesOnlyTooltip")}
            onConfirm={props.purgePages}
          />
          <ConfirmDeleteButton
            icon={<ImageIcon />}
            text={t("cache.clearCoversOnly")}
            title={t("cache.clearCoversOnlyTooltip")}
            onConfirm={props.purgeCovers}
          />
          <Button
            icon={<Icon name="shield-check" />}
            text={t("cache.verifyIntegrity")}
            title={t("cache.verifyIntegrityTooltip")}
            onClick={() => setIntegrityOpen(true)}
          />
        </div>
        <IntegrityModal
          open={integrityOpen()}
          onClose={() => setIntegrityOpen(false)}
          onRepaired={props.onPruned}
        />
      </GroupBox>
      <GroupBox
        class="ds-flex-col"
        title={<IconText icon={<StorageIcon />}>{t("cache.cachedWorksTitle", { count: totalWorks() })}</IconText>}
      >
        <Show
          when={!props.hasRows}
          fallback={
            <>
              <DownloadedToolbar
                inputId="ds-cache-search"
                inputVal={list.inputVal()}
                onInput={list.handleInput}
                inputPlaceholder={t("cache.filterPlaceholder")}
                onClear={list.resetFilter}
                sortId="ds-cache-sort"
                sortValue={list.sortMode()}
                onSortChange={list.setSortMode}
                sortOptions={[
                  { value: "size-desc", label: t("cache.sorts.sizeDesc") },
                  { value: "size-asc", label: t("cache.sorts.sizeAsc") },
                  { value: "download-desc", label: t("browse.downloaded.sorts.lastDownloaded") },
                  { value: "name-asc", label: t("browse.downloaded.sorts.alphabetical") },
                  { value: "read-desc", label: t("browse.downloaded.sorts.lastRead") },
                ]}
                totalChapters={list.filteredRows().length}
                totalBytes={list.totalBytes()}
                countLabel={t("cache.sortBy")}
                cssText="margin-bottom:8px;"
              />

              {/* Legend */}
              <DownloadedLegend />

              <Show when={list.filteredRows().length === 0}>
                <EmptyState style="padding:16px;text-align:center;">
                  <span class="ds-muted">{t("cache.noMatchingWorks")}</span>
                </EmptyState>
              </Show>

              <Show when={list.visible().groups.length > 0 || list.visible().orphans.length > 0}>
                <div class="ds-feed-list">
                  <For each={list.visible().groups}>
                    {(g) => (
                      <SeriesDownloadedCard
                        group={g}
                        defaultViewMode="list"
                        defaultCollapsed={true}
                        onDelete={() => void props.deleteSeries(g)}
                        onDeleteChapter={(cp) => void props.deleteChapter(cp)}
                        isChapterDeleteDisabled={props.isChapterDownloading}
                        hideDelete={() => g.chapters.some((c) => props.isChapterDownloading(c.chapterPermalink))}
                      />
                    )}
                  </For>

                  {/* Orphan / Standalone Chapters */}
                  <Show when={list.visible().orphans.length > 0}>
                    <OrphanDownloadedCard
                      orphans={list.visible().orphans}
                      defaultCollapsed={true}
                      onDeleteAll={() => void props.deleteAllOrphans(list.grouped().orphans)}
                      isChapterDeleteDisabled={props.isChapterDownloading}
                      hideDeleteAll={() => list.visible().orphans.some((o) => props.isChapterDownloading(o.chapterPermalink))}
                    />
                  </Show>
                </div>
              </Show>

              <Show when={list.totalPages() > 1}>
                <div id="ds-downloaded-pager" class="ds-pager-wrap" style="margin-top:8px;">
                  <Pager
                    totalPages={list.totalPages()}
                    currentPage={list.currentPage()}
                    onPage={props.onPage}
                    cssText="justify-content:flex-end;margin:0;"
                  />
                </div>
              </Show>
            </>
          }
        >
          <EmptyState style="padding:24px;text-align:center;">
            <span class="ds-muted">{t("cache.noCachedWorks")}</span>
          </EmptyState>
        </Show>
      </GroupBox>
    </>
  );
}
