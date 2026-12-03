/**
 * Thin wrapper around `@solid-primitives/storage` `makePersisted`.
 *
 * Keeps the existing `persistedSignal(default, options)` call-site shape so
 * all 20+ consumers don't need to change.  The underlying implementation is
 * the well-tested primitives version — synchronous localStorage write inline
 * in the setter, quota-safe, no createEffect race.
 *
 * Migration note: the default serializer is now JSON.stringify/parse (same as
 * the primitives default), wrapped in a legacy-tolerant deserialize that
 * returns the raw string for string-typed signals when JSON.parse fails
 * (plain-string values written by the pre-migration implementation).
 */
import { createSignal, type Signal } from "solid-js";
import { makePersisted, type PersistenceOptions } from "@solid-primitives/storage";
import { log } from "../utils/log";


const memoryMap = new Map<string, string>();
const memoryStorage: Storage = {
  getItem: (key: string) => memoryMap.get(key) ?? null,
  setItem: (key: string, value: string) => { memoryMap.set(key, String(value)); },
  removeItem: (key: string) => { memoryMap.delete(key); },
  clear: () => { memoryMap.clear(); },
  key: (index: number) => Array.from(memoryMap.keys())[index] ?? null,
  get length() { return memoryMap.size; },
};

function getStorage(): Storage {
  if (typeof localStorage !== "undefined") return localStorage;
  return memoryStorage;
}
/**
 * Bridges a module-level `persistedSignal` getter/setter pair into a
 * locally-reactive signal so SolidJS re-renders when the setting changes.
 * The returned setter writes through to the persisted setter *and* updates
 * the local mirror in one step.
 */
export function usePersistedSetting<T>(getter: () => T, setter: (v: T) => unknown) {
  // Follows the module signal; `set` writes through to it and updates the mirror at once.
  const [val, setVal] = createSignal<T>(() => getter());
  const set = (next: T) => {
    setter(next);
    setVal(() => next);
  };
  return [val, set] as const;
}

/** Parse a value persisted via JSON.stringify-or-raw string (legacy quote-wrapped). */
function parsePersistedString(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === "string") return parsed;
    if (parsed != null) return String(parsed);
  } catch (err) {
    log.debug("persisted", "deserialize fallback, raw:", raw, err);
  }
  return raw.replace(/^["']|["']$/g, "").trim();
}

export interface PersistedSignalOptions<T> {
  name?: string;
  serialize?: (data: T) => string;
  deserialize?: (data: string) => T;
}

export function persistedSignal<T>(
  defaultValue: T,
  options: PersistedSignalOptions<T>,
): Signal<T> {
  const isStringType = typeof defaultValue === "string";
  const opts: PersistenceOptions<Signal<T>, undefined> = {
    name: options.name,
    storage: getStorage(),
  };
  if (options.serialize) {
    opts.serialize = options.serialize;
  } else if (isStringType) {
    opts.serialize = (v: T) => (v != null ? String(v) : "");
  } else if (typeof defaultValue === "boolean" || typeof defaultValue === "number") {
    opts.serialize = (v: T) => String(v);
  }

  const customDeserialize = options.deserialize;
  opts.deserialize = (data: string): T => {
    const normalized = isStringType ? parsePersistedString(data) : data;
    let val: T;
    if (customDeserialize) {
      try {
        val = customDeserialize(normalized);
      } catch (err) {
        console.warn(
          `[persistedSignal] custom deserialize failed for key "${options.name}":`,
          data,
          err,
        );
        val = defaultValue;
      }
    } else {
      try {
        val = JSON.parse(data) as T;
      } catch (err) {
        if (isStringType) {
          val = normalized as unknown as T;
        } else {
          if (options.name && typeof localStorage !== "undefined") {
            console.warn(
              `[persistedSignal] failed deserializing key "${options.name}", evicting corrupt value:`,
              data,
              err,
            );
            try {
              localStorage.removeItem(options.name);
            } catch {}
          }
          val = defaultValue;
        }
      }
    }

    // Heal legacy storage: if the stored value is in a legacy format
    // (e.g. JSON-quoted string '"paged"' instead of clean 'paged'), write back
    // the canonical format immediately so localStorage stays clean.
    if (options.name && typeof localStorage !== "undefined") {
      try {
        // String-typed signals always have opts.serialize set above.
        const canonical = opts.serialize ? opts.serialize(val) : JSON.stringify(val);
        if (canonical != null && canonical !== data) {
          localStorage.setItem(options.name, canonical);
        }
      } catch {}
    }

    return val;
  };
  const [get, set] = makePersisted<T>(createSignal<T>(defaultValue as Exclude<T, Function>), opts);
  return [get, set] as Signal<T>;
}
