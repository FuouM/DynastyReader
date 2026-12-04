/**
 * Solid Browse view container. Port of `browse-controller.ts`'s `renderBrowse`:
 *
 *  - Search & Go panel (search typeahead + open-by-URL), collapsible
 *  - sub-tabs row with the persistent top pager + Check Updates button
 *  - six always-mounted tab panes (lazy-load on first activation, instant on
 *    return; data kept alive via `useTabPane`)
 *  - transient search directives consumed at this dispatch boundary
 */

const CHECK_BTN_AUTO_DISMISS_MS = 1500;

import type { SearchClass } from "../types/api";
import { createEffect, createSignal, onCleanup, onSettled, Show } from "solid-js";

import type { JSX } from "@solidjs/web";
import { persistedSignal } from "../lib/persisted-signal";
import { isMobile } from "../stores/platform";
import { navigate, route, setRoute, type BrowseTabId } from "../stores/router";
import { showBanner } from "../stores/topbar";
import { readClipboardText } from "../lib/clipboard";
import { errorMessage } from "../utils/formatting";
import { t } from "../i18n";
import { triggerHaptic } from "../utils/haptics";
import { parseDynastyUrl, parseDynastyEntityUrl, parseMangaDexUrl } from "../api/navigation";
import { suggest } from "../api/directory";
import { activeProvider } from "../stores/provider";
import { getWhitelistRevision } from "../providers/mangadex/db/whitelist.repo";
import { getBlacklistRevision } from "../db/blacklist.repo";
import { getFollowedRevision } from "../db/library-notifiers";
import { searchManga, resolveMangaDexEntity } from "../providers/mangadex/api/manga";
import { formatMangaTitle } from "../providers/mangadex/mapping";
import { Pager } from "../components/Pager";
import { SubTabs, GroupBox, InputField, IconText, Button } from "soulwindow/solid";
import { Typeahead } from "../components/Typeahead";
import {
  SearchIcon,
  RefreshIcon,
  CheckIcon,
  WarningIcon,
  ClipboardIcon,
  ArrowDownIcon,
  ExternalLinkIcon,
} from "../components/icons";
import { log } from "../utils/log";
import {
  getTopPagerFor,
  scrollBrowseToBottom,
  scrollBrowseToTop,

  type BrowsePaneApi,
} from "./browse-state";
import { BrowseFeed } from "./BrowseFeed";
import { BrowseDirectory } from "./BrowseDirectory";
import { BrowseDownloaded } from "./BrowseDownloaded";
import { BrowseSearch } from "./BrowseSearch";
import { getCacheRevision } from "../db/cache.repo";
export async function suggestMangaDex(query: string): Promise<Array<{ name: string; type: string }>> {
  if (!query.trim()) return [];
  try {
    const res = await searchManga({ title: query.trim(), limit: 8 });
    return (res.data || []).map((m) => ({
      name: formatMangaTitle(m),
      type: "Series",
    }));
  } catch {
    return [];
  }
}



interface BrowseTabDef {
  id: BrowseTabId;
  label: string;
  shortLabel?: string;
}

const getBrowseTabs = (): readonly BrowseTabDef[] => [
  { id: "releases", label: t("browse.tabs.releases"), shortLabel: t("browse.tabsShort.releases") },
  { id: "added", label: t("browse.tabs.added"), shortLabel: t("browse.tabsShort.added") },
  { id: "downloaded", label: t("browse.tabs.downloaded"), shortLabel: t("browse.tabsShort.downloaded") },
  { id: "series-dir", label: t("browse.tabs.seriesDir"), shortLabel: t("browse.tabsShort.seriesDir") },
  { id: "tags-dir", label: t("browse.tabs.tagsDir"), shortLabel: t("browse.tabsShort.tagsDir") },
  { id: "search", label: t("browse.tabs.search"), shortLabel: t("browse.tabsShort.search") },
];

export function BrowseView() {
  const [searchGoCollapsed, setSearchGoCollapsed] = persistedSignal(isMobile(), {
    name: "ds-search-go-collapsed",
    serialize: String,
    deserialize: (v) => v === "true",
  });
  const activeTab = (): BrowseTabId => route().browseTab ?? "releases";
  const [searchGoSearchTabOverride, setSearchGoSearchTabOverride] = createSignal<boolean | null>(null);

  createEffect(
    () => activeTab() !== "search",
    (notSearch) => {
      if (notSearch) setSearchGoSearchTabOverride(null);
    },
  );

  const isSearchGoCollapsed = () => {
    if (activeTab() === "search") {
      return searchGoSearchTabOverride() ?? true;
    }
    return searchGoCollapsed();
  };
  const [searchBoxValue, setSearchBoxValue] = createSignal("");
  const [urlValue, setUrlValue] = createSignal("");
  const [checkBtn, setCheckBtn] = createSignal<"idle" | "checking" | "updated" | "error">("idle");
  const paneApis: Record<string, BrowsePaneApi> = {};
  const register = (key: string) => (api: BrowsePaneApi) => {
    paneApis[key] = api;
  };
  let checkTimer: number | null = null;

  onCleanup(() => {
    if (checkTimer !== null) window.clearTimeout(checkTimer);
  });
  const revision = () =>
    getBlacklistRevision() +
    getCacheRevision() +
    getFollowedRevision() +
    (activeProvider() === "mangadex" ? getWhitelistRevision() : 0);
  const tabScrollPositions = new Map<string, number>();
  let lastActiveKey = `${activeProvider()}:${activeTab()}`;
  let wasBrowseActive = route().view === "browse";
  let restoringScroll = false;

  createEffect(
    () => (route().view === "browse" ? `${activeProvider()}:${activeTab()}` : null),
    (currentKey) => {
      if (currentKey !== null) {
        if (!wasBrowseActive || currentKey !== lastActiveKey) {
          lastActiveKey = currentKey;
          wasBrowseActive = true;
          const saved = tabScrollPositions.get(currentKey) ?? 0;
          restoringScroll = true;
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              const paneEl = document.getElementById("ds-pane-browse");
              if (paneEl && route().view === "browse") {
                paneEl.scrollTop = saved;
              }
              requestAnimationFrame(() => {
                restoringScroll = false;
              });
            });
          });
        }
      } else {
        wasBrowseActive = false;
    }
    },
  );
  const [pendingSearch, setPendingSearch] = createSignal<{
    searchQuery?: string;
    withTag?: string;
    searchClass?: SearchClass;
  } | null>(null);


  const activeFor = (tabId: BrowseTabId): (() => boolean) => () =>
    route().view === "browse" && activeTab() === tabId;

  const switchTab = (tabId: BrowseTabId): void => {
    const paneEl = document.getElementById("ds-pane-browse");
    if (paneEl) {
      tabScrollPositions.set(`${activeProvider()}:${activeTab()}`, paneEl.scrollTop);
    }
    setRoute((r) => ({ ...r, browseTab: tabId }));
  };

  // Consume transient search directives (search-box submit, tag pill click,
  // in-app search link) at the dispatch boundary, then clear them from the
  // route so re-activating the tab shows the persisted live-search state.
  createEffect(
    () => {
      const r = route();
      if (r.view !== "browse") return null;
      if ((r.browseTab ?? "releases") !== "search") return null;
      if (r.searchQuery === undefined && r.withTag === undefined && r.searchClass === undefined) return null;
      return r;
    },
    (r) => {
      if (!r) return;
      setPendingSearch({ searchQuery: r.searchQuery, withTag: r.withTag, searchClass: r.searchClass });
      setRoute({ ...r, searchQuery: undefined, withTag: undefined, searchClass: undefined });
    },
  );

  const runSearch = (query: string): void => {
    const q = query.trim();
    if (!q) return;
    setRoute((r) => ({ ...r, browseTab: "search", searchQuery: q }));
    scrollBrowseToTop();
  };

  const openByUrl = async (): Promise<void> => {
    const raw = urlValue().trim();
    if (!raw) {
      showBanner(t("browse.searchAndGo.emptyUrlWarning"));
      return;
    }
    if (activeProvider() === "mangadex") {
      const parsed = parseMangaDexUrl(raw);
      if (!parsed) {
        showBanner(t("browse.searchAndGo.unrecognizedMangaDexUrlWarning"));
        return;
      }
      let kind = parsed.kind;
      if (parsed.isBareUuid) {
        const resolved = await resolveMangaDexEntity(parsed.id);
        if (resolved) {
          kind = resolved;
        }
      }
      if (kind === "chapter") {
        navigate({
          view: "reader",
          chapterPermalink: `mdx:${parsed.id}`,
          chapterTitle: `Chapter ${parsed.id}`,
        });
      } else {
        navigate({
          view: "series",
          seriesPermalink: `mdx:${parsed.id}`,
          seriesName: "MangaDex Series",
        });
      }
      return;
    }
    const entity = parseDynastyEntityUrl(raw);
    const parsed = parseDynastyUrl(raw);
    if (!parsed) {
      showBanner(t("browse.searchAndGo.unrecognizedUrlWarning"));
      return;
    }
    if (parsed.kind === "chapter") {
      navigate({
        view: "reader",
        chapterPermalink: parsed.permalink,
        chapterTitle: parsed.permalink,
      });
    } else if (parsed.kind === "tag") {
      navigate({
        view: "browse",
        browseTab: "search",
        withTag: parsed.permalink,
      });
    } else {
      navigate({
        view: "series",
        seriesPermalink: parsed.permalink,
        seriesName: parsed.permalink,
        seriesType: entity?.kind,
      });
    }
  };

  const pasteUrl = async (): Promise<void> => {
    let text: string;
    try {
      text = (await readClipboardText()).trim();
    } catch (err) {
      log.warn("browse-view", "clipboard read failed:", err);
      showBanner(t("browse.searchAndGo.pasteError", { msg: errorMessage(err) }));
      return;
    }
    if (!text) {
      showBanner(t("browse.searchAndGo.pasteEmpty"));
      return;
    }
    setUrlValue(text);
  };

  const toggleSearchGo = (): void => {
    if (activeTab() === "search") {
      const next = !(searchGoSearchTabOverride() ?? true);
      setSearchGoSearchTabOverride(next);
      return;
    }
    const next = !searchGoCollapsed();
    setSearchGoCollapsed(next);
  };

  const checkUpdates = async (): Promise<void> => {
    if (checkBtn() === "checking") return;
    setCheckBtn("checking");
    const tabId = activeTab();
    const api = paneApis[tabId];
    let hasError = false;
    if (api) {
      try {
        api.reset();
        await api.reload();
      } catch (err) {
        hasError = true;
        log.warn("browse-view", `Failed checking updates for tab ${tabId}:`, err);
      }
    }
    setCheckBtn(hasError ? "error" : "updated");
    if (checkTimer !== null) window.clearTimeout(checkTimer);
    checkTimer = window.setTimeout(() => {
      checkTimer = null;
      setCheckBtn("idle");
    }, CHECK_BTN_AUTO_DISMISS_MS);
  };

  const topCfg = () => getTopPagerFor(activeTab());

  // ── Pull-to-refresh (mobile swipe-down) ──
  const [pullOffset, setPullOffset] = createSignal(0);
  const [pullReady, setPullReady] = createSignal(false);
  const [isPulling, setIsPulling] = createSignal(false);
  let pullStartY = 0;
  let pulling = false;
  const PULL_THRESHOLD_PX = 48;
  const PULL_RELEASE_PX = 36;

  // The pane div belongs to App, so it is only in the document once this view has settled.
  onSettled(() => {
    const paneEl = document.getElementById("ds-pane-browse");
    if (!paneEl) return;
    const listen = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (ev: HTMLElementEventMap[K]) => void,
      opts: AddEventListenerOptions,
    ): (() => void) => {
      paneEl.addEventListener(type, fn as EventListener, opts);
      return () => paneEl.removeEventListener(type, fn as EventListener, opts);
    };
    const onTouchStart = (ev: TouchEvent): void => {
      if (!isMobile()) return;
      if (checkBtn() === "checking") return;
      if (paneEl.scrollTop > 2) return;
      const t = ev.touches[0];
      if (!t || ev.touches.length !== 1) return;
      pullStartY = t.clientY;
      pulling = false;
      setIsPulling(false);
      setPullReady(false);
    };
    const onTouchMove = (ev: TouchEvent): void => {
      if (!isMobile()) return;
      const t = ev.touches[0];
      if (!t || ev.touches.length !== 1) return;
      const dy = t.clientY - pullStartY;
      if (!pulling && dy > 10 && paneEl.scrollTop <= 2) {
        pulling = true;
        setIsPulling(true);
      }
      if (pulling) {
        if (dy > 0 && paneEl.scrollTop <= 2) {
          const damped = Math.min(56, Math.pow(dy, 0.82));
          setPullOffset(damped);
          const ready = damped >= PULL_THRESHOLD_PX;
          const stillReady = pullReady() && damped >= PULL_RELEASE_PX;
          const newReady = ready || stillReady;
          if (newReady && !pullReady()) {
            triggerHaptic("snap");
          }
          setPullReady(newReady);
          if (damped > 10) ev.preventDefault();
        } else {
          setPullOffset(0);
          setPullReady(false);
        }
      }
    };
    const resetPull = (): void => {
      pulling = false;
      setIsPulling(false);
      setPullOffset(0);
      setPullReady(false);
    };
    const onTouchEnd = (): void => {
      if (pulling && pullReady() && pullOffset() >= PULL_RELEASE_PX) {
        triggerHaptic("confirm");
        void checkUpdates();
      }
      resetPull();
    };
    const offs = [
      listen("touchstart", onTouchStart, { passive: true }),
      listen("touchmove", onTouchMove, { passive: false }),
      listen("touchend", onTouchEnd, { passive: true }),
      listen("touchcancel", resetPull, { passive: true }),
    ];
    const onScroll = (): void => {
      if (restoringScroll) return;
      if (route().view === "browse" && paneEl.offsetParent !== null) {
        tabScrollPositions.set(`${activeProvider()}:${activeTab()}`, paneEl.scrollTop);
      }
    };
    offs.push(listen("scroll", onScroll, { passive: true }));
    return () => offs.forEach((off) => off());
  });

  const checkBtnIcon = (): JSX.Element => {
    if (checkBtn() === "checking") return <RefreshIcon spin={true} />;
    if (checkBtn() === "updated") return <CheckIcon />;
    if (checkBtn() === "error") return <WarningIcon />;
    return <RefreshIcon />;
  };

  const checkBtnText = (): string => {
    if (checkBtn() === "checking") return t("browse.feed.checkBtnChecking");
    if (checkBtn() === "updated") return t("browse.feed.checkBtnUpdated");
    if (checkBtn() === "error") return t("browse.feed.checkBtnError");
    return t("browse.feed.checkBtnCheckUpdates");
  };

  return (
    <div
      class="ds-browse-pull-container"
      style={{
        transform: pullOffset() > 0 ? `translate3d(0, ${pullOffset()}px, 0)` : undefined,
        "will-change": isPulling() ? "transform" : "auto",
        transition: isPulling() ? "none" : "transform 0.25s cubic-bezier(0.1, 0.9, 0.2, 1)",
      }}
    >
      <Show when={isMobile() && pullOffset() > 0}>
        <div
          class={["ds-pull-refresh-indicator", { ready: pullReady() }]}
          style={{
            opacity: String(Math.min(1, pullOffset() / 24)),
          }}
        >
          <RefreshIcon spin={checkBtn() === "checking"} />
          <span>{pullReady() ? t("browse.feed.pullReady") : t("browse.feed.pullHint")}</span>
        </div>
      </Show>
      <GroupBox
        class="ds-mb-8"
        collapsible
        collapsed={isSearchGoCollapsed()}
        onToggle={toggleSearchGo}
        title={<IconText icon={<SearchIcon />}>{t("browse.searchAndGo.title")}</IconText>}
      >
          <form
            role="search"
            class="ds-row"
            onSubmit={(ev) => {
              ev.preventDefault();
              (document.activeElement as HTMLElement)?.blur();
              runSearch(searchBoxValue());
            }}
          >
            <div class="ds-search-wrap ds-flex-1">
              <Typeahead
                fetcher={activeProvider() === "mangadex" ? suggestMangaDex : suggest}
                onSelect={(item) => runSearch(item.name)}
                onEnter={(value) => {
                  (document.activeElement as HTMLElement)?.blur();
                  runSearch(value);
                }}
                onInputValue={(value) => setSearchBoxValue(value)}
                placeholder={activeProvider() === "mangadex" ? "Search MangaDex titles, authors, genres..." : t("browse.searchAndGo.inputPlaceholder")}
                maxItems={8}
                debounceMs={250}
              />
            </div>
            <Button
              id="ds-search-btn"
              type="submit"
              icon={<SearchIcon />}
              text={t("browse.searchAndGo.searchButton")}
            />
          </form>
          <form
            class="ds-row"
            onSubmit={(ev) => {
              ev.preventDefault();
              (document.activeElement as HTMLElement)?.blur();
              openByUrl();
            }}
          >
            <InputField
              id="ds-url-input"
              placeholder={activeProvider() === "mangadex" ? "MangaDex URL (https://mangadex.org/title/...) or UUID" : t("browse.searchAndGo.urlPlaceholder")}
              wrapperClass="ds-flex-1"
              value={urlValue()}
              onInput={(val) => setUrlValue(val)}
              onEnter={() => {
                (document.activeElement as HTMLElement)?.blur();
                openByUrl();
              }}
            />
            <Button
              id="ds-url-paste-btn"
              type="button"
              icon={<ClipboardIcon />}
              text={t("browse.searchAndGo.pasteButton")}
              title={t("browse.searchAndGo.pasteTooltip")}
              onClick={() => void pasteUrl()}
            />
            <Button
              id="ds-url-btn"
              type="submit"
              icon={<ExternalLinkIcon />}
              text={t("browse.searchAndGo.openButton")}
            />
          </form>
          <div class="ds-muted ds-mt-2">
            {activeProvider() === "mangadex" ? "Accepted: MangaDex title (mangadex.org/title/...), chapter (mangadex.org/chapter/...), or UUID" : t("browse.searchAndGo.acceptedNotice")}
          </div>
      </GroupBox>

      {/* ── Sub-tabs ────────────────────────────────────────────────────── */}
      <SubTabs
        tabs={getBrowseTabs()}
        activeTab={activeTab()}
        onSwitch={(id) => switchTab(id)}
        compact={isMobile()}
        right={
          <>
            <Button
              id="ds-browse-check-updates-btn"
              class="ds-btn-sm"
              title={t("browse.feed.checkBtnTooltip")}
              disabled={checkBtn() === "checking"}
              onClick={() => void checkUpdates()}
              icon={checkBtnIcon()}
              text={checkBtnText()}
            />
            <div id="ds-browse-top-pager" class="ds-ml-auto">
              <Show when={topCfg() && topCfg()!.totalPages > 1}>
                <Pager
                  totalPages={topCfg()!.totalPages}
                  currentPage={topCfg()!.currentPage}
                  onPage={topCfg()!.onPage}
                  cssText="align-items:center;justify-content:flex-end;margin:0;"
                />
                <Button
                  icon={<ArrowDownIcon />}
                  text={t("common.bottom")}
                  class="ds-scroll-top-btn"
                  title={t("browse.searchAndGo.scrollToBottomTooltip")}
                  onClick={scrollBrowseToBottom}
                />
              </Show>
            </div>
          </>
        }
      />

      {/* ── Persistent tab panes ────────────────────────────────────────── */}
      <div id="ds-browse-content" class="ds-browse-content">
        <div
          id="ds-browse-tab-releases"
          class={["ds-browse-tab-pane", { "ds-hidden": !activeFor("releases")() }]}
        >
          <BrowseFeed
            tabId="releases"
            active={activeFor("releases")}
            revision={revision}
            register={register("releases")}
          />
        </div>
        <div
          id="ds-browse-tab-added"
          class={["ds-browse-tab-pane", { "ds-hidden": !activeFor("added")() }]}
        >
          <BrowseFeed
            tabId="added"
            active={activeFor("added")}
            revision={revision}
            register={register("added")}
          />
        </div>
        <div
          id="ds-browse-tab-downloaded"
          class={["ds-browse-tab-pane", { "ds-hidden": !activeFor("downloaded")() }]}
        >
          <BrowseDownloaded
            tabId="downloaded"
            active={activeFor("downloaded")}
            revision={revision}
            register={register("downloaded")}
          />
        </div>
        <div
          id="ds-browse-tab-series-dir"
          class={["ds-browse-tab-pane", { "ds-hidden": !activeFor("series-dir")() }]}
        >
          <BrowseDirectory
            kind="series"
            tabId="series-dir"
            active={activeFor("series-dir")}
            revision={revision}
            register={register("series-dir")}
          />
        </div>
        <div
          id="ds-browse-tab-tags-dir"
          class={["ds-browse-tab-pane", { "ds-hidden": !activeFor("tags-dir")() }]}
        >
          <BrowseDirectory
            kind="tags"
            tabId="tags-dir"
            active={activeFor("tags-dir")}
            revision={revision}
            register={register("tags-dir")}
          />
        </div>
        <div
          id="ds-browse-tab-search"
          class={["ds-browse-tab-pane", { "ds-hidden": !activeFor("search")() }]}
        >
          <BrowseSearch
            active={activeFor("search")}
            revision={revision}
            transient={pendingSearch()}
            onTransientConsumed={() => setPendingSearch(null)}
            register={register("search")}
          />
        </div>
      </div>
    </div>
  );
}
