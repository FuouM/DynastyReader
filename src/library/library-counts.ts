import { type Accessor } from "solid-js";
import { createAsyncResource } from "../lib/async-resource";
import { query as dynastyQuery } from "../db/client";
import { query as mangadexQuery } from "../providers/mangadex/db/client";
import { initMangaDexDb } from "../providers/mangadex/db/schema";
import { log } from "../utils/log";
import { activeProvider } from "../stores/provider";
import { dbReady } from "../stores/router";
import {
  getFollowedRevision,
  getBookmarksRevision,
  getHistoryRevision,
} from "../db/library-notifiers";
import { getCollectionsRevision } from "../db/collections.repo";
import { getLocalRevision } from "../db/local.repo";
import type { LibraryTabId } from "../types/routes";

export type LibraryCounts = Partial<Record<LibraryTabId, number>>;

async function countTable(runQuery: typeof dynastyQuery, table: string): Promise<number> {
  try {
    const rows = await runQuery<{ count?: number; c?: number }>(
      `SELECT COUNT(*) as count FROM ${table}`,
    );
    return Number(rows[0]?.count ?? rows[0]?.c ?? 0);
  } catch (err) {
    log.error("library-counts", `failed counting ${table}:`, err);
    return 0;
  }
}

async function fetchLibraryCounts(provider = activeProvider()): Promise<LibraryCounts> {
  if (provider === "mangadex") {
    try {
      await initMangaDexDb();
      const [followed, bookmarks, history] = await Promise.all([
        countTable(mangadexQuery, "followed_manga"),
        countTable(mangadexQuery, "bookmarks"),
        countTable(mangadexQuery, "reading_history"),
      ]);
      return { followed, bookmarks, history };
    } catch {
      return { followed: 0, bookmarks: 0, history: 0 };
    }
  }

  const [followed, collections, bookmarks, history, local] = await Promise.all([
    countTable(dynastyQuery, "followed_series"),
    countTable(dynastyQuery, "collections"),
    countTable(dynastyQuery, "bookmarks"),
    countTable(dynastyQuery, "reading_history"),
    countTable(dynastyQuery, "local_series"),
  ]);
  return { followed, collections, bookmarks, history, local };
}

export function useLibraryCounts(): {
  counts: Accessor<LibraryCounts>;
  refetchCounts: () => Promise<void>;
} {
  const [countsResource, { refetch }] = createAsyncResource(
    () =>
      dbReady()
        ? {
            provider: activeProvider(),
            followed: getFollowedRevision(),
            bookmarks: getBookmarksRevision(),
            history: getHistoryRevision(),
            collections: getCollectionsRevision(),
            local: getLocalRevision(),
          }
        : undefined,
    ({ provider }) => fetchLibraryCounts(provider),
  );
  const counts: Accessor<LibraryCounts> = () => countsResource() ?? {};
  return {
    counts,
    refetchCounts: async () => {
      await refetch();
    },
  };
}
