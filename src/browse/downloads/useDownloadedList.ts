/**
 * Filter, sort, grouping and pagination state for a list of fully cached chapters.
 * Shared by the Browse "Downloaded" tab and the Cache Management view.
 */

import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import { debounce } from "@solid-primitives/scheduled";
import type { FullyCachedChapterRow } from "../../db/cache.repo";
import { persistedSignal } from "../../lib/persisted-signal";
import { buildGroups } from "./buildGroups";
import {
  DOWNLOADED_SORT_MODES,
  type DownloadedModel,
  type DownloadedSeriesGroup,
  type DownloadedSortMode,
  type ProcessedCachedChapter,
} from "./types";

const PAGE_SIZE = 15;
const FILTER_DEBOUNCE_MS = 200;

// Each series group occupies one slot and each orphan chapter occupies its own slot, so pages
// hold PAGE_SIZE items regardless of how many oneshots exist.
type DisplayItem =
  | { kind: "group"; group: DownloadedSeriesGroup }
  | { kind: "orphan"; orphan: ProcessedCachedChapter };

export interface DownloadedListOptions {
  /** localStorage key of the saved sort mode. */
  sortKey: string;
  defaultSort: DownloadedSortMode;
}

export function useDownloadedList(
  model: Accessor<DownloadedModel | undefined>,
  options: DownloadedListOptions,
) {
  const [currentPage, setCurrentPage] = createSignal(1);
  const [sortMode, setSavedSortMode] = persistedSignal<DownloadedSortMode>(options.defaultSort, {
    name: options.sortKey,
    deserialize: (v) => DOWNLOADED_SORT_MODES.find((mode) => mode === v) ?? options.defaultSort,
  });
  /** Text in the filter box; `query` follows it after a short debounce. */
  const [inputVal, setInputVal] = createSignal("");
  const [query, setQuery] = createSignal("");
  const applyQuery = debounce((val: string) => {
    setQuery(val);
    setCurrentPage(1);
  }, FILTER_DEBOUNCE_MS);

  const handleInput = (val: string): void => {
    setInputVal(val);
    applyQuery(val);
  };
  const resetFilter = (): void => {
    applyQuery.clear();
    setInputVal("");
    setQuery("");
    setCurrentPage(1);
  };
  const setSortMode = (mode: DownloadedSortMode): void => {
    setSavedSortMode(mode);
    setCurrentPage(1);
  };

  const filteredRows = createMemo<FullyCachedChapterRow[]>(() => {
    const rows = model()?.rows ?? [];
    const q = query().trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.chapterTitle.toLowerCase().includes(q) ||
        r.seriesName?.toLowerCase().includes(q) ||
        r.chapterPermalink.toLowerCase().includes(q),
    );
  });

  const grouped = createMemo(() => {
    const data = model();
    return buildGroups(
      filteredRows(),
      data?.readHistoryMap ?? new Map(),
      data?.bookmarkSet ?? new Set(),
      data?.volumeMap ?? new Map(),
      sortMode(),
    );
  });

  const displayItems = createMemo<DisplayItem[]>(() => {
    const { groups, orphans } = grouped();
    return [
      ...groups.map((group): DisplayItem => ({ kind: "group", group })),
      ...orphans.map((orphan): DisplayItem => ({ kind: "orphan", orphan })),
    ];
  });

  const totalPages = createMemo(() => Math.max(1, Math.ceil(displayItems().length / PAGE_SIZE)));

  const visible = createMemo(() => {
    const start = (currentPage() - 1) * PAGE_SIZE;
    const groups: DownloadedSeriesGroup[] = [];
    const orphans: ProcessedCachedChapter[] = [];
    for (const item of displayItems().slice(start, start + PAGE_SIZE)) {
      if (item.kind === "group") groups.push(item.group);
      else orphans.push(item.orphan);
    }
    return { groups, orphans };
  });

  // Clamp the current page when deletions/reloads shrink the page count,
  // otherwise the user is stranded on an empty page with the pager hidden.
  createEffect(
    () => ({ pages: totalPages(), current: currentPage() }),
    ({ pages, current }) => {
      if (current > pages) setCurrentPage(pages);
    },
  );

  const totalBytes = createMemo(() => filteredRows().reduce((acc, r) => acc + r.totalSizeBytes, 0));

  return {
    inputVal,
    query,
    handleInput,
    resetFilter,
    sortMode,
    setSortMode,
    filteredRows,
    totalBytes,
    /** Every group and orphan matching the filter, across all pages. */
    grouped,
    /** Groups and orphans on the current page. */
    visible,
    totalPages,
    currentPage,
    setCurrentPage,
  };
}

export type DownloadedList = ReturnType<typeof useDownloadedList>;
