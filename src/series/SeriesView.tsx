/**
 * Solid Series detail view. Port of `ui-series.ts`:
 * - metadata + categorized tag rows, sanitized description, cover
 * - Series & Anthologies taggables grid
 * - volume-grouped chapter list with sort toggle and per-chapter badges
 * - top-bar actions: Follow / Add to... / Blacklist / Refresh / open-external
 * - standalone chapter/oneshot permalink fallback -> reader
 */

import { createEffect, createMemo, createSignal, onCleanup, Show, type Accessor } from "solid-js";
import { createAsyncResource } from "../lib/async-resource";
import type { JSX } from "@solidjs/web";
import { extractVolumeHeader, decodeEntities, canonicalUrl, errorMessage } from "../utils/formatting";
import { isMobile } from "../stores/platform";
import { navigate, route, setSessionTab } from "../stores/router";
import { setActions, setTitle, showBanner } from "../stores/topbar";
import { seriesTypeToPath, isScanlatorTag, sortTagsByCategory } from "../taxonomy";
import { t, getRandomLoadingMessage } from "../i18n";
import { fetchChapter, fetchSeries, getSeriesCover } from "../api/series";
import { enqueueChapters } from "../ipc";
import { persistedSignal } from "../lib/persisted-signal";
import { getQueuePageTotals } from "../db/cache-aggregate";
import { addBlacklistedSeries, isSeriesBlacklisted, removeBlacklistedSeries } from "../db/blacklist.repo";
import {
  followSeries,
  isSeriesFollowed,
  getHistoryPermalinks,
  getProgressForSeries,
  unfollowSeries,
  markChapterRead,
  markChapterUnread,
  getProgressRevision,
  getHistoryRevision,
  getBookmarksRevision,
} from "../db/library.repo";
import { getCachedPageCounts, getCacheRevision } from "../db/cache.repo";
import type { SeriesProgressRow } from "../types/db";
import type { Series } from "../types/api";
import { Loading, ErrorRetryRow, useDelayedSpinner } from "soulwindow/solid";
import { useAddToCollection } from "../components/AddToCollectionModal";
import { BlacklistIcon } from "../components/icons";
import { SeriesHeader, SeriesTaggables, SeriesActions, SeriesResumeBanner, chronologicalChapters } from "./SeriesComponents";
import { SeriesChapterList, type ChapterMeta } from "./SeriesChapterList";
import { Pager } from "../components/Pager";

/** Thrown when the permalink turned out to be a standalone chapter (redirected). */
class SeriesRedirected extends Error {}
function isContainerType(t?: string | null): boolean {
  const lower = (t ?? "").toLowerCase();
  return lower === "local" || lower === "author" || lower === "scanlator" || lower === "tag";
}

function collectChapters(series: Series): ChapterMeta[] {
  const out: ChapterMeta[] = [];
  let volumeHeader: string | undefined;

  const isRegularSeries = (series.type ?? "").toLowerCase() === "series";
  const seriesTagPerms = new Set((series.tags ?? []).map((t) => (t.permalink || "").toLowerCase()));
  const seriesTagNames = new Set((series.tags ?? []).map((t) => (t.name || "").toLowerCase()));
  const containerPerm = (series.permalink || "").toLowerCase();
  const containerName = (series.name || "").toLowerCase();

  for (const t of series.taggings ?? []) {
    if (t.header) {
      volumeHeader = t.header;
      continue;
    }
    if (t.permalink) {
      const title = t.title || t.permalink;
      const scanlatorTag = t.tags?.find((tag) => isScanlatorTag(tag.type));

      const rawChapterTags = (t.tags ?? []).filter((tag) => {
        if (isScanlatorTag(tag.type)) return false;
        const p = (tag.permalink || "").toLowerCase();
        const n = (tag.name || "").toLowerCase();
        if (p === containerPerm || n === containerName) return false;
        if (isRegularSeries && (seriesTagPerms.has(p) || seriesTagNames.has(n))) return false;
        return true;
      });

      const uniqueTags = rawChapterTags.length > 0 ? sortTagsByCategory(rawChapterTags) : undefined;

      out.push({
        title,
        permalink: t.permalink,
        released_on: t.released_on ?? undefined,
        volumeHeader: volumeHeader || extractVolumeHeader(title),
        scanlatorGroup: scanlatorTag?.permalink ? scanlatorTag.permalink.replace(/^mdx-group:/, "") : undefined,
        scanlatorGroupName: scanlatorTag?.name,
        tags: uniqueTags,
      });
    }
  }
  return out;
}

export function SeriesView() {
  // Back to page 1 whenever another series opens.
  const seriesPermalink = createMemo(() => route().seriesPermalink);
  const [currentPage, setCurrentPage] = createSignal(() => (seriesPermalink(), 1));

  const [forceTick, setForceTick] = createSignal(0);
  const [busyFollow, setBusyFollow] = createSignal(false);
  const [busyBlacklist, setBusyBlacklist] = createSignal(false);
  const [busyDownload, setBusyDownload] = createSignal(false);
  const [sortOrder, setSortOrder] = persistedSignal<"asc" | "desc">("asc", {
    name: "ds_series_sort_order",
    deserialize: (v) => (v === "desc" ? "desc" : "asc"),
  });
  const [followed, setFollowed] = createSignal(false);
  const [blacklisted, setBlacklisted] = createSignal(false);
  const addToCol = useAddToCollection();

  const [localState, setLocalState] = createSignal<{
    progress: Map<string, SeriesProgressRow>;
    cacheCounts: Map<string, number>;
    readHistorySet: Set<string>;
    queueTotals: Map<string, number>;
  }>({
    progress: new Map(),
    cacheCounts: new Map(),
    readHistorySet: new Set(),
    queueTotals: new Map(),
  });

  const [data, { refetch }] = createAsyncResource(
    () => ({
      permalink: route().seriesPermalink,
      type: route().seriesType,
      page: currentPage(),
      forceTick: forceTick(),
    }),
    async ({ permalink, type, page, forceTick: tick }) => {
      if (!permalink) throw new Error(t("series.missingPermalinkError"));

      let series: Series;
      try {
        series = await fetchSeries(permalink, tick > 0, type, page);
      } catch (err) {
        if (
          !permalink.startsWith("mdx:") &&
          !permalink.startsWith("mdx-author:") &&
          !permalink.startsWith("mdx-group:") &&
          !permalink.startsWith("mdx-tag:") &&
          !permalink.startsWith("local:")
        ) {
          try {
            const ch = await fetchChapter(permalink);
            if (ch && ((ch.pages && ch.pages.length > 0) || ch.title)) {
              navigate({
                view: "reader",
                chapterPermalink: permalink,
                chapterTitle: ch.title || permalink,
              });
              throw new SeriesRedirected();
            }
          } catch (inner) {
            if (inner instanceof SeriesRedirected) throw inner;
          }
        }
        throw err;
      }

      const followedVal = await isSeriesFollowed(permalink);
      const blacklistedVal = isSeriesBlacklisted(permalink, series.name);
      setFollowed(followedVal);
      setBlacklisted(blacklistedVal);

      let coverPath: string | null = null;
      try {
        coverPath = await getSeriesCover(permalink, series.cover ?? null);
      } catch {
        // Cover is decorative; a failed download must not block the page.
      }

      const chapters = collectChapters(series);
      return { series, coverPath, chapters };
    },
  );

  // Synchronize local chapter read/cached/progress state reactively without refetching metadata
  createEffect(
    () => {
      const d = data();
      if (!d) return undefined;
      // Track SQLite revisions reactively
      getCacheRevision();
      getProgressRevision();
      getHistoryRevision();
      getBookmarksRevision();
      return d;
    },
    (d) => {
      if (!d) return;
      const permalink = d.series.permalink;
      const chapterPermalinks = d.chapters.map((c) => c.permalink);

      void (async () => {
        try {
          const [p, c, h, qt] = await Promise.all([
            getProgressForSeries(permalink),
            getCachedPageCounts(chapterPermalinks),
            getHistoryPermalinks(chapterPermalinks),
            getQueuePageTotals(chapterPermalinks),
          ]);
          setLocalState({
            progress: new Map(p.map((r) => [r.chapter_permalink, r])),
            cacheCounts: new Map(c.map((r) => [r.chapter_permalink, r.n])),
            readHistorySet: h,
            queueTotals: qt,
          });
        } catch (err) {
          const msg = errorMessage(err);
          showBanner(t("series.progressLoadError", { msg }));
        }
      })();
    },
  );
  const showSpinner = useDelayedSpinner(() => data.loading);

  // Publish the series top-bar actions and update title whenever the data is ready.
  // On mobile the topbar is too narrow for these buttons — render them in-body
  // instead and clear the topbar slot (Phase 5.2).
  createEffect(
    () => {
      const d = data();
      return d ? { d, mobile: isMobile() } : undefined;
    },
    (v) => {
      if (!v) return;
      const { series, coverPath } = v.d;
      const seriesPermalink = series.permalink;
      const seriesName = series.name;
      const openUrl = canonicalUrl(seriesTypeToPath(series.type), seriesPermalink);

      setTitle(decodeEntities(seriesName));
      setSessionTab((current) => {
        if (!current || current.route.view !== "series") return current;
        return {
          ...current,
          title: seriesName,
          route: { ...current.route, seriesName },
        };
    });

    if (v.mobile) {
      setActions(null);
      return;
    }
    setActions(() => (
      <SeriesActions
        followed={followed}
        busyFollow={busyFollow}
        onToggleFollow={() => void handleToggleFollow()}
        blacklisted={blacklisted}
        busyBlacklist={busyBlacklist}
        onToggleBlacklist={() => void handleToggleBlacklist()}
        onRefresh={() => setForceTick((t) => t + 1)}
        onOpenAddToCol={(anchorEl) =>
          addToCol.open(
            {
              permalink: seriesPermalink,
              title: seriesName,
              kind: "series",
              cover: coverPath,
            },
            anchorEl,
          )
        }
        openUrl={series.type === "local" ? "" : openUrl}
        seriesType={series.type}
        onDownloadAll={isContainerType(series.type) ? undefined : () => void handleDownloadAll()}
      />
    ));
    },
  );

  onCleanup(() => setActions(null));

  const handleToggleFollow = async (): Promise<void> => {
    const d = data();
    if (!d) return;
    const { series, coverPath, chapters } = d;
    const seriesPermalink = series.permalink;
    const seriesName = series.name;
    const sorted = chronologicalChapters(chapters);
    const latest = sorted[sorted.length - 1];
    setBusyFollow(true);
    try {
      if (followed()) {
        await unfollowSeries(seriesPermalink);
        setFollowed(false);
        showBanner(t("series.unfollowedBanner", { name: seriesName }));
      } else {
        await followSeries({
          permalink: seriesPermalink,
          name: seriesName,
          cover: coverPath,
          latestChapterPermalink: latest?.permalink ?? null,
          latestChapterTitle: latest?.title ?? null,
        });
        setFollowed(true);
        showBanner(t("series.followingBanner", { name: seriesName }));
      }
    } catch (err) {
      const msg = errorMessage(err);
      showBanner(t("series.followErrorBanner", { msg }));
    } finally {
      setBusyFollow(false);
    }
  };

  const handleToggleBlacklist = async (): Promise<void> => {
    const d = data();
    if (!d) return;
    const { series } = d;
    const seriesPermalink = series.permalink;
    const seriesName = series.name;
    setBusyBlacklist(true);
    try {
      if (blacklisted()) {
        await removeBlacklistedSeries(seriesPermalink);
        setBlacklisted(false);
        showBanner(t("series.unblacklistedBanner", { name: seriesName }));
      } else {
        await addBlacklistedSeries(seriesPermalink, seriesName);
        setBlacklisted(true);
        showBanner(t("series.blacklistedBanner", { name: seriesName }));
      }
    } catch (err) {
      const msg = errorMessage(err);
      showBanner(t("series.blacklistErrorBanner", { msg }));
    } finally {
      setBusyBlacklist(false);
    }
  };
  const handleDownloadAll = async (): Promise<void> => {
    if (busyDownload()) return;
    const d = data();
    if (!d) return;
    setBusyDownload(true);
    const { series, chapters } = d;
    const reqs = chronologicalChapters(chapters).map((ch, idx) => ({
      series_permalink: series.permalink,
      series_title: series.name,
      chapter_permalink: ch.permalink,
      chapter_title: ch.title,
      chapter_index: idx,
    }));
    try {
      const result = await enqueueChapters(reqs);
      if (result.already_queued_count > 0) {
        showBanner(
          t("series.downloadQueuedPartialBanner", {
            count: result.queued_count,
            skipped: result.already_queued_count,
          }),
        );
      } else {
        showBanner(t("series.downloadQueuedBanner", { count: result.queued_count }));
      }
    } catch (err) {
      showBanner(errorMessage(err));
    } finally {
      setBusyDownload(false);
    }
  };
  const handleDownloadSingleChapter = async (ch: ChapterMeta): Promise<void> => {
    if (busyDownload()) return;
    const d = data();
    if (!d) return;
    setBusyDownload(true);
    const sorted = chronologicalChapters(d.chapters);
    const idx = sorted.findIndex((c) => c.permalink === ch.permalink);
    const reqs = [
      {
        series_permalink: d.series.permalink,
        series_title: d.series.name,
        chapter_permalink: ch.permalink,
        chapter_title: ch.title,
        chapter_index: idx >= 0 ? idx : 0,
      },
    ];
    try {
      const result = await enqueueChapters(reqs);
      if (result.already_queued_count > 0) {
        showBanner(t("series.downloadQueuedPartialBanner", { count: 0, skipped: 1 }));
      } else {
        showBanner(t("series.downloadQueuedSingleBanner"));
      }
      refetch();
    } catch (err) {
      showBanner(errorMessage(err));
    } finally {
      setBusyDownload(false);
    }
  };

  const handleToggleRead = async (ch: ChapterMeta, isCurrentlyRead: boolean): Promise<void> => {
    const d = data();
    if (!d) return;
    try {
      if (isCurrentlyRead) {
        await markChapterUnread(ch.permalink);
      } else {
        await markChapterRead({
          chapterPermalink: ch.permalink,
          seriesPermalink: d.series.permalink,
          seriesName: d.series.name,
          chapterTitle: ch.title,
          pageTotal: localState().progress.get(ch.permalink)?.page_total,
        });
      }
      refetch();
    } catch (err) {
      showBanner(errorMessage(err));
    }
  };

  const handleOpenAddToCol = (anchorEl: HTMLElement): void => {
    const d = data();
    if (!d) return;
    addToCol.open(
      {
        permalink: d.series.permalink,
        title: d.series.name,
        kind: "series",
        cover: d.coverPath,
      },
      anchorEl,
    );
  };

  const ordered = createMemo<ChapterMeta[]>(() => {
    const chs = data()?.chapters ?? [];
    return sortOrder() === "asc" ? chs : [...chs].reverse();
  });

  return (
    <>
      <Show when={!(data.error instanceof SeriesRedirected) && !data() && showSpinner()}>
        <Loading message={getRandomLoadingMessage()} />
      </Show>
      <Show when={!(data.error instanceof SeriesRedirected) && !data.loading && data.error !== undefined && !data()}>
        <ErrorRetryRow
          message={t("series.loadError", { msg: errorMessage(data.error) })}
          onRetry={() => void refetch()}
        />
      </Show>
      <Show when={data() !== undefined}>
      <SeriesBody
        data={{
          series: data()!.series,
          coverPath: data()!.coverPath,
          chapters: data()!.chapters,
          progress: localState().progress,
          cacheCounts: localState().cacheCounts,
          readHistorySet: localState().readHistorySet,
          queueTotals: localState().queueTotals,
        }}
        ordered={ordered}
        sortOrder={sortOrder}
        setSortOrder={setSortOrder}
        blacklisted={blacklisted}
        mobileActions={
          <SeriesActions
            followed={followed}
            busyFollow={busyFollow}
            onToggleFollow={() => void handleToggleFollow()}
            blacklisted={blacklisted}
            busyBlacklist={busyBlacklist}
            onToggleBlacklist={() => void handleToggleBlacklist()}
            onRefresh={() => setForceTick((t) => t + 1)}
            onOpenAddToCol={handleOpenAddToCol}
            openUrl={canonicalUrl(seriesTypeToPath(data()!.series.type), data()!.series.permalink)}
            seriesType={data()!.series.type}
            onDownloadAll={isContainerType(data()!.series.type) ? undefined : () => void handleDownloadAll()}
          />
        }
        onDownloadChapter={handleDownloadSingleChapter}
        onToggleRead={handleToggleRead}
        onPage={(p) => {
          setCurrentPage(p);
          const el = document.getElementById("ds-pane-dynamic");
          if (el) el.scrollTop = 0;
        }}
      />
      </Show>

      {addToCol.host}
    </>
  );
}

function SeriesBody(props: {
  data: {
    series: Series;
    coverPath: string | null;
    chapters: ChapterMeta[];
    progress: Map<string, SeriesProgressRow>;
    cacheCounts: Map<string, number>;
    readHistorySet: Set<string>;
    queueTotals: Map<string, number>;
  };
  blacklisted: () => boolean;
  ordered: Accessor<ChapterMeta[]>;
  sortOrder: Accessor<"asc" | "desc">;
  setSortOrder: (v: "asc" | "desc") => void;
  mobileActions: JSX.Element;
  onDownloadChapter?: (ch: ChapterMeta) => Promise<void> | void;
  onToggleRead?: (ch: ChapterMeta, isCurrentlyRead: boolean) => Promise<void> | void;
  onPage: (p: number) => void;
}) {
  return (
    <>
      <Show when={props.blacklisted()}>
        <div class="ds-row ds-blacklist-notice">
          <BlacklistIcon
            filled={true}
            class="ds-bl-series-icon"
          />
          <span>
            {t("series.blacklistNotice")}
          </span>
        </div>
      </Show>

      <SeriesHeader series={props.data.series} coverPath={props.data.coverPath} />

      <Show when={isMobile()}>
        <div class="ds-series-mobile-actions">
          {props.mobileActions}
        </div>
      </Show>

      <SeriesResumeBanner
        series={props.data.series}
        chapters={props.data.chapters}
        progress={props.data.progress}
        readHistorySet={props.data.readHistorySet}
      />

      <SeriesTaggables series={props.data.series} />

      <SeriesChapterList
        series={props.data.series}
        chapters={props.data.chapters}
        ordered={props.ordered}
        progress={props.data.progress}
        cacheCounts={props.data.cacheCounts}
        readHistorySet={props.data.readHistorySet}
        queueTotals={props.data.queueTotals}
        sortOrder={props.sortOrder}
        setSortOrder={props.setSortOrder}
        onDownloadChapter={props.onDownloadChapter}
        onToggleRead={props.onToggleRead}
      />

      <Show when={props.data.series.total_pages && props.data.series.total_pages > 1}>
        <div class="ds-pager-wrap ds-mt-10" style="justify-content: center; margin-bottom: 16px;">
          <Pager
            totalPages={props.data.series.total_pages!}
            currentPage={props.data.series.current_page || 1}
            onPage={props.onPage}
          />
        </div>
      </Show>
    </>
  );
}

