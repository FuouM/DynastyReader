/**
 * Shared resource, revision subscription, delayed spinner, and pane API registration
 * lifecycle hook for Library panes. Extracted to eliminate 4x duplication in `panes.tsx`.
 */

import { createEffect, createSignal, onSettled, type Accessor } from "solid-js";
import { createAsyncResource, type AsyncResource } from "../lib/async-resource";
import { useDelayedSpinner } from "soulwindow/solid";
import { activeProvider } from "../stores/provider";
/**
 * In-session memory of each pane's current page so navigating away from the
 * Library and back restores the user's place. Keyed by the pane's stable
 * `getRevision` function reference (each pane passes a distinct accessor).
 */
const panePageMemory = new Map<string, Map<unknown, number>>();

function getProviderPage(provider: string, key: unknown): number {
  return panePageMemory.get(provider)?.get(key) ?? 1;
}

function setProviderPage(provider: string, key: unknown, page: number): void {
  let m = panePageMemory.get(provider);
  if (!m) {
    m = new Map();
    panePageMemory.set(provider, m);
  }
  m.set(key, page);
}

/** Reads `totalPages` from a pane fetch result, tolerating a nested `res` wrapper. */
function extractTotalPages(d: unknown): number | undefined {
  if (!d || typeof d !== "object") return undefined;
  const o = d as { totalPages?: unknown; res?: { totalPages?: unknown } };
  if (typeof o.totalPages === "number") return o.totalPages;
  if (typeof o.res?.totalPages === "number") return o.res.totalPages;
  return undefined;
}

export interface LibraryPaneApi {
  /** Forces a refetch of the panel data (keeps current page). */
  refetch: () => Promise<unknown>;
  /** Resets pagination back to page 1. */
  reset: () => void;
}

export interface LibraryPaneProps {
  register: (api: LibraryPaneApi) => void;
}

export interface UseLibraryPaneResourceOptions<T> {
  id?: string;
  getRevision: () => number;
  fetcher: (page: number) => Promise<T>;
  register?: (api: LibraryPaneApi) => void;
  deps?: () => unknown;
}

export interface LibraryPaneResourceResult<T> {
  page: Accessor<number>;
  setPage: (p: number | ((prev: number) => number)) => void;
  data: AsyncResource<T>;
  refetch: () => Promise<unknown>;
  showSpinner: Accessor<boolean>;
  error: Accessor<unknown>;
}

export function useLibraryPaneResource<T>(
  options: UseLibraryPaneResourceOptions<T>,
): LibraryPaneResourceResult<T> {
  const pageKey = options.id ?? options.getRevision;
  // Follows the provider: switching providers restores that provider's remembered page.
  const [page, setPageRaw] = createSignal(() => getProviderPage(activeProvider(), pageKey));
  const setPage = (p: number | ((prev: number) => number)): void => {
    setPageRaw((prev) => {
      const next = typeof p === "function" ? p(prev) : p;
      setProviderPage(activeProvider(), pageKey, next);
      return next;
    });
  };

  if (options.deps) {
    createEffect(
      options.deps,
      () => {
        setPage(1);
      },
      { defer: true },
    );
  }

  const [data, { refetch }] = createAsyncResource(
    () => ({
      page: page(),
      rev: options.getRevision(),
      provider: activeProvider(),
      deps: options.deps ? options.deps() : undefined,
    }),
    ({ page: p }) => options.fetcher(p),
  );

  // Clamp the page when deletions shrink the result set, otherwise the user
  // is stranded on an empty page with the pager hidden.
  createEffect(
    () => {
      const d = data();
      const total = d === undefined ? undefined : extractTotalPages(d);
      return total === undefined ? undefined : { clamped: Math.max(1, total), page: page() };
    },
    (v) => {
      if (v && v.page > v.clamped) setPage(v.clamped);
    },
  );

  const showSpinner = useDelayedSpinner(() => data.loading);

  onSettled(() => {
    options.register?.({
      refetch: async () => refetch(),
      reset: () => setPage(1),
    });
  });

  return {
    page,
    setPage,
    data,
    refetch: async () => refetch(),
    showSpinner,
    error: () => data.error,
  };
}
