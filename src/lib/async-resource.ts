/**
 * Async data with explicit loading / error state, for views that branch on them inline.
 *
 * Solid 2 dropped `createResource`: async values now live in computations
 * (`createMemo(() => fetchX(id()))`) under `<Loading>` / `<Errored>` boundaries, with transitions
 * that hold a change until its data lands. DynastyReader's views were built on the 1.x shape
 * (`data()`, `data.loading`, `data.error`, `refetch`, `mutate`) and show their own spinners,
 * error rows and stale-while-reloading lists. This keeps that shape on plain signals so the
 * Solid 2 port changes no loading behaviour; moving a view to async memos is a separate step.
 *
 * Differences from 1.x `createResource`:
 * - `data()` returns `undefined` in the error state instead of throwing.
 * - The first fetch starts when effects run after the first render, not during creation;
 *   `loading` reads true until then (false right after, if the source is empty).
 */
import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";

export interface AsyncResource<T> {
  /** Latest value; kept while a reload is in flight, `undefined` after an error. */
  (): T | undefined;
  /** True while a fetch is in flight. */
  readonly loading: boolean;
  /** The last fetch's error, or `undefined`. */
  readonly error: unknown;
}

export interface AsyncResourceActions<T> {
  /** Fetch again with the current source. Resolves with the new value (or `undefined` on error / no source). */
  refetch: () => Promise<T | undefined>;
  /** Replace the value locally (no fetch). */
  mutate: (next: T | undefined | ((prev: T | undefined) => T | undefined)) => void;
}

type SourceValue<S> = S | false | null | undefined;

export function createAsyncResource<T>(fetcher: () => Promise<T> | T): [AsyncResource<T>, AsyncResourceActions<T>];
export function createAsyncResource<S, T>(
  source: Accessor<SourceValue<S>>,
  fetcher: (source: S) => Promise<T> | T,
): [AsyncResource<T>, AsyncResourceActions<T>];
export function createAsyncResource<S, T>(
  a: Accessor<SourceValue<S>> | (() => Promise<T> | T),
  b?: (source: S) => Promise<T> | T,
): [AsyncResource<T>, AsyncResourceActions<T>] {
  const source: Accessor<SourceValue<S>> = b ? (a as Accessor<SourceValue<S>>) : () => true as S;
  const fetcher = (b ?? (a as () => Promise<T> | T)) as (source: S) => Promise<T> | T;

  const [value, setValue] = createSignal<T | undefined>(undefined);
  // Starts true: the first fetch begins when effects run, right after the first render.
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<unknown>(undefined);

  let run = 0;
  let current: SourceValue<S> = undefined;

  const load = async (s: SourceValue<S>): Promise<T | undefined> => {
    const id = ++run;
    if (s === undefined || s === null || s === false) {
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    try {
      const next = await fetcher(s);
      if (id !== run) return next;
      setValue(() => next);
      setError(undefined);
      return next;
    } catch (err) {
      if (id !== run) return undefined;
      setValue(undefined);
      setError(() => err);
      return undefined;
    } finally {
      if (id === run) setLoading(false);
    }
  };

  // The memo gives the source 1.x's equality check: an equal source does not refetch.
  const key = createMemo(() => source());
  createEffect(
    () => key(),
    (s) => {
      current = s;
      void load(s);
    },
  );

  const resource = (() => (error() === undefined ? value() : undefined)) as AsyncResource<T>;
  Object.defineProperties(resource, {
    loading: { get: () => loading() },
    error: { get: () => error() },
  });

  return [
    resource,
    {
      refetch: () => load(current),
      mutate: (next) => {
        setValue((prev) => (typeof next === "function" ? (next as (p: T | undefined) => T | undefined)(prev) : next));
      },
    },
  ];
}
