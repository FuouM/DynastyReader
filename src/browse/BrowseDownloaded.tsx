/**
 * Solid Browse downloaded-chapters pane. Port of `browse-downloaded.ts`:
 * lists fully-cached chapters for offline reading with a quick filter and
 * local pagination (15/page). The filter resets when leaving the Browse view.
 *
 * Grouping: chapters that belong to a series are grouped by seriesPermalink;
 * orphan chapters (no series) stay as individual rows below the groups.
 */

import { createEffect, For, Show, type Accessor } from "solid-js";
import { route } from "../stores/router";
import { t } from "../i18n";
import { activeProvider } from "../stores/provider";
import { getProvider } from "../providers";
import { DownloadManager } from "./DownloadManager";
import { enrichCachedChapters } from "../db/cache-aggregate";
import {
  scrollBrowseToTop,
  setTopPagerFor,
  useTabPane,
  type BrowsePaneApi,
} from "./browse-state";
import { Pager } from "../components/Pager";
import { Loading, EmptyState, useDelayedSpinner } from "soulwindow/solid";
import { SeriesDownloadedCard } from "./downloads/SeriesDownloadedCard";
import { OrphanDownloadedCard } from "./downloads/OrphanDownloadedCard";
import { DownloadedToolbar, DownloadedLegend } from "./downloads/DownloadedToolbar";
import { useDownloadedList } from "./downloads/useDownloadedList";
import type { DownloadedModel } from "./downloads/types";

export interface BrowseDownloadedProps {
  tabId: string;
  active: Accessor<boolean>;
  revision: Accessor<number>;
  register?: (api: BrowsePaneApi) => void;
}

export function BrowseDownloaded(props: BrowseDownloadedProps) {
  const pane = useTabPane<DownloadedModel>({
    active: props.active,
    revision: props.revision,
    load: async () => {
      const rows = await getProvider(activeProvider()).getDownloadedChapterRows();
      const enriched = await enrichCachedChapters(rows);
      return { rows, ...enriched };
    },
  });
  props.register?.({ reload: pane.reload, reset: pane.reset });
  const showSpinner = useDelayedSpinner(() => pane.loading());

  const list = useDownloadedList(pane.data, {
    sortKey: "ds_downloaded_sort_mode",
    defaultSort: "download-desc",
  });

  createEffect(
    () => route().view !== "browse",
    (away) => {
      if (away) list.resetFilter();
    },
  );

  const goToPage = (page: number) => {
    if (page < 1 || page > list.totalPages()) return;
    list.setCurrentPage(page);
    scrollBrowseToTop();
  };

  createEffect(
    () => (props.active() ? { pages: list.totalPages(), cur: list.currentPage() } : null),
    (v) => {
      if (!v) return;
      setTopPagerFor(props.tabId, {
        totalPages: v.pages,
        currentPage: v.cur,
        onPage: (p) => goToPage(p),
      });
    },
  );

  return (
    <div class="ds-tab-pane active" id="ds-tab-downloaded">
      {/* Header Controls Bar */}
      <DownloadedToolbar
        inputId="ds-downloaded-search"
        inputVal={list.inputVal()}
        onInput={list.handleInput}
        inputPlaceholder={t("browse.downloaded.filterPlaceholder")}
        onClear={list.resetFilter}
        sortId="ds-downloaded-sort"
        sortValue={list.sortMode()}
        onSortChange={list.setSortMode}
        sortOptions={[
          { value: "download-desc", label: t("browse.downloaded.sorts.lastDownloaded") },
          { value: "name-asc", label: t("browse.downloaded.sorts.alphabetical") },
          { value: "read-desc", label: t("browse.downloaded.sorts.lastRead") },
          { value: "size-desc", label: t("cache.sorts.sizeDesc") },
          { value: "size-asc", label: t("cache.sorts.sizeAsc") },
        ]}
        totalChapters={list.filteredRows().length}
        totalBytes={list.totalBytes()}
        countLabel={t("browse.downloaded.sortBy")}
      />

      {/* Download Manager for Active Downloads */}
      <DownloadManager onComplete={() => pane.reload()} />
      {/* Legend */}
      <DownloadedLegend />

      <div id="ds-downloaded-body">
        <Show when={list.filteredRows().length === 0 && pane.data() !== undefined}>
          <EmptyState
            style="padding:24px;text-align:center;"
            icon="cloud-arrow-down"
          >
            <span class="ds-muted">
              {list.query().trim()
                ? t("browse.downloaded.noMatching")
                : t("browse.downloaded.emptyTitle")}
            </span>
          </EmptyState>
        </Show>

        <Show when={list.visible().groups.length > 0 || list.visible().orphans.length > 0}>
          <div class="ds-feed-list">
            <For each={list.visible().groups}>
              {(g) => <SeriesDownloadedCard group={g} />}
            </For>

            {/* Orphan / Standalone Chapters */}
            <Show when={list.visible().orphans.length > 0}>
              <OrphanDownloadedCard
                orphans={list.visible().orphans}
                totalCount={list.grouped().orphans.length}
              />
            </Show>
          </div>
        </Show>
      </div>

      <div id="ds-downloaded-pager" class="ds-pager-wrap">
        <Show when={list.totalPages() > 1}>
          <Pager totalPages={list.totalPages()} currentPage={list.currentPage()} onPage={goToPage} cssText="justify-content:flex-end;margin:0;" />
        </Show>
      </div>

      <Show when={showSpinner() && pane.data() === undefined}>
        <Loading message={t("common.loading")} />
      </Show>
    </div>
  );
}
