/**
 * Reader state — extracted from `reader-session.ts` (P3-A).
 * Pure reactive state: all `createSignal`/`createStore` + derived `createMemo`
 * (`isHorizontal`, `isSpread`, `spreads`, `slideIndex`, `progress`, `chapterNav`).
 * No DOM, no queue, no persistence — keeps `ReaderSession` as thin orchestrator.
 */

import { createMemo, createSignal as createQueuedSignal, createStore, flush, getOwner } from "solid-js";
import { t } from "../i18n";
import { computeSpreads, spreadIndexOf, getAdjacentChapters } from "./reader-spread";
import type { ChapterPage } from "../types/api";
import type { ChapterRef } from "../types/routes";
import type { FitMode, PagedLayout, ReaderMode, ReadingDirection, SpreadGroup } from "../types/reader";
import {
  getEffectiveDefaultReaderMode,
  getEffectiveDefaultPagedLayout,
  getDefaultReadingDirection,
  isCoverOffsetDefaultEnabled,
  getDefaultFitMode,
  getScrollLock,
} from "./settings";
import type { SlotStateKind } from "./reader-queue";


/**
 * Solid 2 queues every write until the next flush, so a read right after a write still sees the
 * old value. `ReaderSession` and its helpers are imperative code written against 1.x, where a
 * write outside `batch` took effect at once, and they read state straight back after writing
 * it. The reader's signals and stores therefore flush after each write made from an event
 * handler or async callback (no owner), which is what 1.x did. Writes during component setup
 * (an owner is set) and inside effects (a flush is already running: `flush()` does nothing)
 * stay queued, as in 1.x. `readerBatch` groups writes into one flush.
 */
let batchDepth = 0;

function flushWrite(): void {
  if (batchDepth === 0 && !getOwner()) flush();
}

/** Runs `fn` with the reader's writes held back, then flushes them together. */
export function readerBatch<T>(fn: () => T): T {
  batchDepth++;
  try {
    return fn();
  } finally {
    batchDepth--;
    flushWrite();
  }
}

function createSignal<T>(value: T): [get: () => T, set: (v: T | ((prev: T) => T)) => T] {
  // ownedWrite: the session writes its own state during component setup (route seeding,
  // already-decoded images), which 1.x allowed.
  const [get, set] = createQueuedSignal<T>(value as Exclude<T, Function>, { ownedWrite: true });
  return [
    get,
    (v) => {
      const next = set(v as Exclude<T, Function> | ((prev: T) => T));
      flushWrite();
      return next;
    },
  ];
}

/** A keyed record store. Setting a key to `undefined` removes it, as a 1.x store write did. */
export interface KeyedStore<V> {
  /** The store (reads track). */
  0: Readonly<Record<number, V | undefined>>;
  /** Sets one key, or replaces the whole record with `() => next`. */
  1: (keyOrReplace: number | (() => Record<number, V | undefined>), value?: V | undefined) => void;
}

function createKeyedStore<V>(): KeyedStore<V> {
  const [store, setStore] = createStore<Record<number, V | undefined>>({});
  const set = (keyOrReplace: number | (() => Record<number, V | undefined>), value?: V | undefined): void => {
    setStore((draft) => {
      if (typeof keyOrReplace === "function") {
        for (const k of Object.keys(draft)) delete draft[Number(k)];
        Object.assign(draft, keyOrReplace());
      } else if (value === undefined) {
        delete draft[keyOrReplace];
      } else {
        draft[keyOrReplace] = value;
      }
    });
    flushWrite();
  };
  return { 0: store, 1: set };
}

export interface SlotStateRecord {
  kind: SlotStateKind;
  message: string;
}

export interface ReaderState {
  // Loaded data
  seriesPermalink: () => string | null;
  setSeriesPermalink: (v: string | null) => void;
  seriesType: () => string | null;
  setSeriesType: (v: string | null) => void;
  seriesName: () => string;
  setSeriesName: (v: string) => void;
  chapterPermalink: () => string;
  setChapterPermalink: (v: string) => void;
  chapterTitle: () => string;
  setChapterTitle: (v: string) => void;
  chapterList: () => ChapterRef[];
  setChapterList: (v: ChapterRef[]) => void;
  pages: () => ChapterPage[];
  setPages: (v: ChapterPage[]) => void;
  // Runtime
  currentIndex: () => number;
  setCurrentIndex: (v: number) => void;
  atEnd: () => boolean;
  setAtEnd: (v: boolean) => void;
  mode: () => ReaderMode;
  setModeSignal: (v: ReaderMode) => void;
  pagedLayout: () => PagedLayout;
  setPagedLayoutSignal: (v: PagedLayout) => void;
  layoutAutoDetected: () => boolean;
  setLayoutAutoDetected: (v: boolean) => void;
  isLongStrip: () => boolean;
  setIsLongStrip: (v: boolean) => void;
  direction: () => ReadingDirection;
  setDirectionSignal: (v: ReadingDirection) => void;
  directionAutoDetected: () => boolean;
  setDirectionAutoDetected: (v: boolean) => void;
  coverOffset: () => boolean;
  setCoverOffsetSignal: (v: boolean) => void;
  widePages: () => ReadonlySet<number>;
  setWidePagesSignal: (v: ReadonlySet<number> | ((prev: ReadonlySet<number>) => ReadonlySet<number>)) => void;
  fitMode: () => FitMode;
  setFitModeSignal: (v: FitMode) => void;
  zoomScale: () => number;
  setZoomScaleSignal: (v: number | ((prev: number) => number)) => void;
  scrollLock: () => boolean;
  setScrollLockSignal: (v: boolean | ((prev: boolean) => boolean)) => void;
  isFullscreen: () => boolean;
  setIsFullscreenSignal: (v: boolean) => void;
  loading: () => boolean;
  setLoading: (v: boolean) => void;
  error: () => string | null;
  setError: (v: string | null) => void;
  empty: () => boolean;
  setEmpty: (v: boolean) => void;
  bookmarked: () => boolean;
  setBookmarked: (v: boolean) => void;
  restoring: () => boolean;
  setRestoring: (v: boolean) => void;
  toolbarVisible: () => boolean;
  setToolbarVisible: (v: boolean) => void;
  controlsOpen: () => boolean;
  setControlsOpen: (v: boolean) => void;
  cachedCount: () => number;
  setCachedCount: (v: number) => void;
  estimatedAspectRatio: () => number;
  setEstimatedAspectRatio: (v: number) => void;
  // Stores
  cachedPages: KeyedStore<string>;
  slotStates: KeyedStore<SlotStateRecord>;
  pageDimensions: KeyedStore<{ width: number; height: number }>;
  // Derived
  isHorizontal: () => boolean;
  isSpread: () => boolean;
  spreads: () => SpreadGroup[];
  slideIndex: () => number;
  progress: () => {
    full: string;
    short: string;
    currentNumStr: string;
    totalNumStr: string;
    maxCurrentChars: number;
    pct: number;
    width: number;
    cachedNote: string;
    title: string;
    prevDisabled: boolean;
    nextDisabled: boolean;
  };
  chapterNav: () => { prevDisabled: boolean; nextDisabled: boolean };
  adjacentChapters: () => { prevCh: ChapterRef | null; nextCh: ChapterRef | null };
  chapterNavigating: () => boolean;
  setChapterNavigating: (v: boolean) => void;
}

export function createReaderState(): ReaderState {
  const [seriesPermalink, setSeriesPermalink] = createSignal<string | null>(null);
  const [seriesType, setSeriesType] = createSignal<string | null>(null);
  const [seriesName, setSeriesName] = createSignal("");
  const [chapterPermalink, setChapterPermalink] = createSignal("");
  const [chapterTitle, setChapterTitle] = createSignal("");
  const [chapterList, setChapterList] = createSignal<ChapterRef[]>([]);
  const [pages, setPages] = createSignal<ChapterPage[]>([]);
  const [currentIndex, setCurrentIndex] = createSignal(0);
  const [atEnd, setAtEnd] = createSignal(false);
  const defaultDir = getDefaultReadingDirection();
  const [mode, setModeSignal] = createSignal<ReaderMode>(getEffectiveDefaultReaderMode());
  const [pagedLayout, setPagedLayoutSignal] = createSignal<PagedLayout>(getEffectiveDefaultPagedLayout());
  const [layoutAutoDetected, setLayoutAutoDetected] = createSignal(false);
  const [isLongStrip, setIsLongStrip] = createSignal(false);
  const [direction, setDirectionSignal] = createSignal<ReadingDirection>(defaultDir === "auto" ? "rtl" : defaultDir);
  const [directionAutoDetected, setDirectionAutoDetected] = createSignal(defaultDir === "auto");
  const [coverOffset, setCoverOffsetSignal] = createSignal(isCoverOffsetDefaultEnabled());
  const [widePages, setWidePagesSignal] = createSignal<ReadonlySet<number>>(new Set());
  const [fitMode, setFitModeSignal] = createSignal<FitMode>(getDefaultFitMode());
  const [zoomScale, setZoomScaleSignal] = createSignal(1.0);
  const [scrollLock, setScrollLockSignal] = createSignal(getScrollLock());
  const [isFullscreen, setIsFullscreenSignal] = createSignal(false);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [empty, setEmpty] = createSignal(false);
  const [bookmarked, setBookmarked] = createSignal(false);
  const [restoring, setRestoring] = createSignal(false);
  const [toolbarVisible, setToolbarVisible] = createSignal(true);
  const [controlsOpen, setControlsOpen] = createSignal(false);
  const [cachedCount, setCachedCount] = createSignal(0);
  const [estimatedAspectRatio, setEstimatedAspectRatio] = createSignal(0);
  const cachedPages = createKeyedStore<string>();
  const slotStates = createKeyedStore<SlotStateRecord>();
  const pageDimensions = createKeyedStore<{ width: number; height: number }>();

  const isHorizontal = createMemo(() => mode() === "paged");
  const isSpread = createMemo(() => mode() === "paged" && pagedLayout() === "spread");
  // Reuse unchanged SpreadGroup objects across recomputes so ReaderStrip's
  // identity-keyed <For> keeps existing spread DOM (no full teardown / image
  // re-decode when widePages or coverOffset changes leave groups identical).
  const spreads = createMemo<SpreadGroup[]>((prev?: SpreadGroup[]) => {
    const next = computeSpreads(pages().length, coverOffset(), (i) => widePages().has(i));
    return next.map((g, idx) => {
      const p = prev?.[idx];
      return p &&
        p.spreadIndex === g.spreadIndex &&
        p.isWide === g.isWide &&
        p.isStandaloneCover === g.isStandaloneCover &&
        p.pageIndices.length === g.pageIndices.length &&
        p.pageIndices.every((v, i) => v === g.pageIndices[i])
        ? p
        : g;
    });
  });
  const slideIndex = createMemo(() => (isSpread() ? spreadIndexOf(spreads(), currentIndex()) : currentIndex()));

  const progress = createMemo(() => {
    const total = pages().length;
    const idx = currentIndex();
    const count = cachedCount();
    const cachedNote = count > 0 ? t("reader.session.cachedBadge", { count, total }) : "";
    const spreadList = isSpread() ? spreads() : [];
    const isSpreadActive = spreadList.length > 0;
    const curSpread = isSpreadActive ? spreadIndexOf(spreadList, idx) : 0;
    const pct = isSpreadActive
      ? Math.round(((curSpread + 1) / spreadList.length) * 100)
      : total > 0 ? Math.round(((idx + 1) / total) * 100) : 0;
    let currentNumStr = `${idx + 1}`;
    let fullPageStr = `Page ${idx + 1} of ${total}`;
    let shortPageStr = `${idx + 1} / ${total}`;
    const group = isSpreadActive ? spreadList[curSpread] : undefined;
    if (group) {
      const first = (group.pageIndices[0] ?? idx) + 1;
      if (group.pageIndices.length > 1) {
        const last = (group.pageIndices[group.pageIndices.length - 1] ?? idx) + 1;
        currentNumStr = `${first}–${last}`;
        fullPageStr = `Pages ${first}–${last} of ${total}`;
        shortPageStr = `${first}–${last} / ${total}`;
      } else {
        currentNumStr = `${first}`;
        fullPageStr = `Page ${first} of ${total}`;
        shortPageStr = `${first} / ${total}`;
      }
    }
    const maxCurrentChars = isSpreadActive ? `${spreadList.length}`.length + 2 : `${total}`.length;
    const title = isSpreadActive ? `Spread ${curSpread + 1} of ${spreadList.length}` : fullPageStr;
    const prevDisabled = isSpreadActive ? curSpread === 0 : idx === 0;
    const nextDisabled = isSpreadActive ? curSpread >= spreadList.length - 1 : idx >= total - 1;
    return {
      full: fullPageStr,
      short: shortPageStr,
      currentNumStr,
      totalNumStr: `${total}`,
      maxCurrentChars,
      pct,
      width: pct,
      cachedNote,
      title,
      prevDisabled,
      nextDisabled,
    };
  });

  const [chapterNavigating, setChapterNavigating] = createSignal(false);

  const adjacentChapters = createMemo(() => {
    return getAdjacentChapters(chapterList(), chapterPermalink(), chapterTitle());
  });

  const chapterNav = createMemo(() => {
    const { prevCh, nextCh } = adjacentChapters();
    const navigating = chapterNavigating();
    return {
      prevDisabled: prevCh === null || navigating,
      nextDisabled: nextCh === null || navigating,
    };
  });

  return {
    seriesPermalink,
    setSeriesPermalink,
    seriesName,
    setSeriesName,
    chapterPermalink,
    setChapterPermalink,
    seriesType,
    setSeriesType,
    chapterTitle,
    setChapterTitle,
    chapterList,
    setChapterList,
    pages,
    setPages,
    currentIndex,
    setCurrentIndex,
    atEnd,
    setAtEnd,
    mode,
    setModeSignal,
    pagedLayout,
    setPagedLayoutSignal,
    layoutAutoDetected,
    setLayoutAutoDetected,
    isLongStrip,
    setIsLongStrip,
    direction,
    setDirectionSignal,
    directionAutoDetected,
    setDirectionAutoDetected,
    coverOffset,
    setCoverOffsetSignal,
    widePages,
    setWidePagesSignal,
    fitMode,
    setFitModeSignal,
    zoomScale,
    setZoomScaleSignal,
    scrollLock,
    setScrollLockSignal,
    isFullscreen,
    setIsFullscreenSignal,
    loading,
    setLoading,
    error,
    setError,
    empty,
    setEmpty,
    bookmarked,
    setBookmarked,
    restoring,
    setRestoring,
    toolbarVisible,
    setToolbarVisible,
    controlsOpen,
    setControlsOpen,
    cachedCount,
    setCachedCount,
    estimatedAspectRatio,
    setEstimatedAspectRatio,
    cachedPages,
    slotStates,
    pageDimensions,
    isHorizontal,
    isSpread,
    spreads,
    slideIndex,
    progress,
    chapterNav,
    adjacentChapters,
    chapterNavigating,
    setChapterNavigating,
  };
}
