/**
 * Solid Browse in-app Search tab. Port of `browse-search.ts`:
 *
 *  - live search state (query, category filters, with/without tag chips, sort)
 *  - `searchDynasty` results with blacklist split (hide/warn), offline icons,
 *    kind icons, author/doujin links, and add-to-collection quick actions
 *  - typeahead suggestions via `suggest` for the query and tag inputs
 */

const SEARCH_TYPEAHEAD_DEBOUNCE_MS = 250;
const TAG_TYPEAHEAD_DEBOUNCE_MS = 200;

import { createEffect, createMemo, createSignal, For, Show, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { showBanner } from "../stores/topbar";
import { decodeEntities, errorMessage } from "../utils/formatting";
import { t } from "../i18n";
import { searchDynasty } from "../api/search";
import { suggest } from "../api/directory";
import { getBlacklistMode, isItemBlacklisted } from "../db/blacklist.repo";
import { activeProvider } from "../stores/provider";
import { getFullyCachedChapterPermalinks } from "../db/cache.repo";
import type { BlacklistMode } from "../types/blacklist";
import {
  setTopPagerFor,
  useTabPane,
  type BrowsePaneApi,
} from "./browse-state";
import { createSearchFilters } from "./useSearchFilters";
import { searchMangaDex, suggestMangaDex, suggestMangaDexTags } from "./mangadex-search";
import { useCoverHydration } from "./browse-covers";
import { Pager } from "../components/Pager";
import { Loading, EmptyState, ErrorRetryRow, GroupBox, Select, IconText, Button, Icon, useDelayedSpinner } from "soulwindow/solid";
import { Typeahead } from "../components/Typeahead";
import { ChapterTagsToggle } from "../components/ActionButtons";
import { BlacklistNotice } from "../components/Badges";
import { SearchResultRow, type SearchRow } from "./SearchResultRow";
import { useTriggerWarning } from "../components/TriggerWarning";
import { useAddToCollection } from "../components/AddToCollectionModal";
import type {
  SearchClass,
  SearchResultPage,
} from "../types/api";
import {
  SearchIcon,
  ClearIcon,
  CheckIcon,
} from "../components/icons";
import { log } from "../utils/log";

const getAllClasses = (): { id: SearchClass; label: string }[] => [
  { id: "Series", label: t("browse.search.classes.series") },
  { id: "Chapter", label: t("browse.search.classes.chapter") },
  { id: "Anthology", label: t("browse.search.classes.anthology") },
  { id: "Doujin", label: t("browse.search.classes.doujin") },
  { id: "Issue", label: t("browse.search.classes.issue") },
  { id: "Author", label: t("browse.search.classes.author") },
  { id: "Scanlator", label: t("browse.search.classes.scanlator") },
  { id: "General", label: t("browse.search.classes.general") },
  { id: "Pairing", label: t("browse.search.classes.pairing") },
];
interface SearchModel {
  pageData: SearchResultPage;
  fullyCachedSet: Set<string>;
  blMode: BlacklistMode;
}
/** Tag typeahead plus the removable chips already picked (used for "with" and "without" tags). */
function TagFilterField(props: {
  icon: string;
  label: string;
  placeholder: string;
  draft: string;
  onDraft: (value: string) => void;
  fetcher: (query: string) => Promise<Array<{ name: string; type: string }>>;
  onAdd: (tag: string) => void;
  chipsId: string;
  chipClass: string;
  sign: "+" | "-";
  tags: string[];
  onRemove: (tag: string) => void;
}) {
  return (
    <div class="ds-col-4">
      <div class="ds-label-sm">
        <IconText icon={<Icon name={props.icon} />}>{props.label}</IconText>
      </div>
      <div class="ds-relative">
        <Typeahead
          value={props.draft}
          onInputValue={props.onDraft}
          fetcher={props.fetcher}
          onSelect={(item) => props.onAdd(item.name)}
          onEnter={props.onAdd}
          placeholder={props.placeholder}
          maxItems={6}
          debounceMs={TAG_TYPEAHEAD_DEBOUNCE_MS}
        />
      </div>
      <div id={props.chipsId} class="ds-chip-container">
        <For each={props.tags}>
          {(tag) => (
            <span class={`ds-row ds-chip ${props.chipClass}`}>
              <span>{props.sign} {decodeEntities(tag)}</span>
              <Icon name="x" class="ds-chip-remove-icon" onClick={() => props.onRemove(tag)} />
            </span>
          )}
        </For>
      </div>
    </div>
  );
}

export interface BrowseSearchProps {
  active: Accessor<boolean>;
  revision: Accessor<number>;
  transient: { searchQuery?: string; withTag?: string; searchClass?: SearchClass } | null;
  onTransientConsumed: () => void;
  register?: (api: BrowsePaneApi) => void;
}

export function BrowseSearch(props: BrowseSearchProps) {
  const filters = createSearchFilters();
  const { q, setQ, classes, setClasses, withTags, withoutTags, sort, setSort, withDraft, setWithDraft, withoutDraft, setWithoutDraft } = filters;
  const [showHidden, setShowHidden] = createSignal(false);
  const triggerWarning = useTriggerWarning();
  const addToCol = useAddToCollection();

  const pane = useTabPane<SearchModel>({
    active: props.active,
    revision: props.revision,
    load: async (page) => {
      if (activeProvider() === "mangadex") {
        const pageData = await searchMangaDex(filters, page);
        return { pageData, fullyCachedSet: new Set<string>(), blMode: getBlacklistMode() };
      }
      const params = {
        q: q(),
        classes: classes().size > 0 ? Array.from(classes()) : undefined,
        withTags: withTags().length > 0 ? withTags() : undefined,
        withoutTags: withoutTags().length > 0 ? withoutTags() : undefined,
        sort: sort() || undefined,
        page,
      };
      try {
        const pageData = await searchDynasty(params);
        let fullyCachedSet = new Set<string>();
        try {
          const chapterPermalinks = pageData.items
            .filter((it) => it.kind === "chapter")
            .map((it) => it.permalink);
          fullyCachedSet = await getFullyCachedChapterPermalinks(chapterPermalinks);
        } catch (cacheCheckErr) {
          log.debug("browse-search", "failed to check fully cached chapter permalinks:", cacheCheckErr);
        }
        return { pageData, fullyCachedSet, blMode: getBlacklistMode() };
      } catch (err) {
        const msg = errorMessage(err);
        showBanner(t("browse.search.searchFailedBanner", { msg }));
        throw err;
      }
    },
  });
  props.register?.({ reload: pane.reload, reset: pane.reset });
  const showSpinner = useDelayedSpinner(pane.loading);


  createEffect(
    () => props.transient,
    (t) => {
      if (!t) return;
      filters.applyTransient(t);
      setShowHidden(false);
      pane.goToPage(1);
      props.onTransientConsumed();
    },
  );

  /** Wraps a filter mutation so it also jumps back to page 1. */
  const thenFirstPage =
    <A extends unknown[]>(mutate: (...args: A) => void) =>
    (...args: A): void => {
      mutate(...args);
      pane.goToPage(1);
    };
  const runSearch = thenFirstPage(filters.runSearch);
  const toggleClass = thenFirstPage(filters.toggleClass);
  const clearAll = thenFirstPage(filters.clearAll);
  const addWithTag = thenFirstPage(filters.addWithTag);
  const addWithoutTag = thenFirstPage(filters.addWithoutTag);
  const removeWithTag = thenFirstPage(filters.removeWithTag);
  const removeWithoutTag = thenFirstPage(filters.removeWithoutTag);
  const tagSuggest = (query: string): Promise<Array<{ name: string; type: string }>> =>
    activeProvider() === "mangadex" ? suggestMangaDexTags(query) : suggest(query);

  const [hostEl, setHostEl] = createSignal<HTMLElement | null>(null);

  createEffect(
    () => pane.data(),
    (model) => {
      if (!model) return;
      setTopPagerFor("search", {
        totalPages: model.pageData.totalPages,
        currentPage: model.pageData.currentPage,
        onPage: (p) => pane.goToPage(p),
      });
    },
  );


  useCoverHydration(hostEl, props.active, pane.data);

  const model = (): SearchModel | undefined => pane.data();

  const resultRows = createMemo<SearchRow[]>(() => {
    const m = model();
    if (!m) return [];
    const rows: SearchRow[] = [];
    for (const item of m.pageData.items) {
      const isSeriesKind =
        item.kind === "series" || item.kind === "anthology" || item.kind === "doujin";
      const seriesInfo = isSeriesKind
        ? { permalink: item.permalink, name: item.title }
        : { name: item.doujin?.name };
      const check = isItemBlacklisted(item.tags, seriesInfo);
      rows.push({ item, isBlacklisted: check.blacklisted, matchedTags: check.matchedTags });
    }
    return rows;
  });

  const normalRows = createMemo<SearchRow[]>(() => resultRows().filter((r) => !r.isBlacklisted));
  const blacklistedRows = createMemo<SearchRow[]>(() => resultRows().filter((r) => r.isBlacklisted));

  const paneErrorText = (): string => errorMessage(pane.error());

  const renderResultRow = (row: SearchRow): JSX.Element => (
    <SearchResultRow
      row={row}
      isFullyCached={model()?.fullyCachedSet.has(row.item.permalink) ?? false}
      blMode={model()?.blMode ?? "hide"}
      onWarn={(title, matchedTags, proceed) => triggerWarning.warn(title, matchedTags, proceed)}
      onAddToCol={addToCol.open}
    />
  );

  return (
    <div ref={setHostEl}>
      <GroupBox
        class="ds-search-panel"
        title={<IconText icon={<SearchIcon />}>{t("browse.search.panelTitle")}</IconText>}
        actions={<ChapterTagsToggle />}
      >
        <div class="ds-col">
          <form
            role="search"
            class="ds-flex-row"
            onSubmit={(ev) => {
              ev.preventDefault();
              (document.activeElement as HTMLElement)?.blur();
              runSearch(q());
            }}
          >
            <div class="ds-search-wrap ds-flex-1 ds-relative">
              <Typeahead
                value={q()}
                onInputValue={setQ}
                fetcher={activeProvider() === "mangadex" ? suggestMangaDex : suggest}
                onSelect={(item) => {
                  setQ(item.name);
                  pane.goToPage(1);
                }}
                onEnter={(value) => {
                  (document.activeElement as HTMLElement)?.blur();
                  runSearch(value);
                }}
                placeholder={t("browse.search.inputPlaceholder")}
                debounceMs={SEARCH_TYPEAHEAD_DEBOUNCE_MS}
              />
            </div>
            <Button
              id="ds-tab-search-submit"
              type="submit"
              style="font-weight:600;"
              icon={<SearchIcon />}
              text={t("browse.search.searchButton")}
            />
            <Button
              id="ds-tab-search-reset"
              type="button"
              title={t("browse.search.resetFiltersTooltip")}
              icon={<ClearIcon />}
              text={t("common.clear")}
              onClick={clearAll}
            />
          </form>

          <div class="ds-col-4">
            <div class="ds-label-sm">
              {t("browse.search.categoryFilter")}
            </div>
            <div id="ds-search-classes-row" class="ds-row-wrap">
              <Button
                class={`ds-btn-xs${classes().size === 0 ? " active" : ""}`}
                onClick={() => {
                  setClasses(new Set<SearchClass>());
                  pane.goToPage(1);
                }}
                icon={classes().size === 0 ? <CheckIcon size={11} /> : undefined}
                text={t("browse.search.classesAll")}
              />
              <For each={getAllClasses()}>
                {(c) => {
                  const isActive = () => classes().has(c.id);
                  return (
                    <Button
                      class={`ds-btn-xs${isActive() ? " active" : ""}`}
                      onClick={() => toggleClass(c.id)}
                      icon={isActive() ? <CheckIcon size={11} /> : undefined}
                      text={c.label}
                    />
                  );
                }}
              </For>
            </div>
          </div>

          <div
            class="ds-search-grid"
          >
            <TagFilterField
              icon="plus-circle"
              label={t("browse.search.withTags")}
              placeholder={t("browse.search.withTagsPlaceholder")}
              draft={withDraft()}
              onDraft={setWithDraft}
              fetcher={tagSuggest}
              onAdd={addWithTag}
              chipsId="ds-search-with-chips"
              chipClass="ds-chip-primary"
              sign="+"
              tags={withTags()}
              onRemove={removeWithTag}
            />

            <TagFilterField
              icon="dash-circle"
              label={t("browse.search.withoutTags")}
              placeholder={t("browse.search.withoutTagsPlaceholder")}
              draft={withoutDraft()}
              onDraft={setWithoutDraft}
              fetcher={tagSuggest}
              onAdd={addWithoutTag}
              chipsId="ds-search-without-chips"
              chipClass="ds-chip-danger"
              sign="-"
              tags={withoutTags()}
              onRemove={removeWithoutTag}
            />

            <div class="ds-col-4">
              <div class="ds-label-sm">
                <IconText icon={<Icon name="sort-down" />}>{t("browse.search.sortOrder")}</IconText>
              </div>
              <Select
                id="ds-search-sort"
                aria-label={t("browse.search.sortOrder")}
                class="ds-search-sort"
                value={sort()}
                onChange={(val) => {
                  setSort(val);
                  pane.goToPage(1);
                }}
                options={[
                  { value: "", label: t("browse.search.sorts.bestMatch") },
                  { value: "name", label: t("browse.search.sorts.alphabetical") },
                  { value: "created_at", label: t("browse.search.sorts.dateAdded") },
                  { value: "released_on", label: t("browse.search.sorts.releaseDate") },
                ]}
              />
            </div>
          </div>
        </div>
      </GroupBox>

      <div id="ds-search-results-area" class="ds-stack-6">
        <Show when={showSpinner() && pane.loading() && pane.error() === undefined}>
          <Loading message={t("browse.search.searching")} />
        </Show>

        <Show when={!pane.loading() && model() !== undefined && pane.error() === undefined}>
          <div
            class="ds-row ds-results-header ds-row-between"
          >
            <div class="ds-results-title">
              <IconText icon={<Icon name="list-stars" />}>{t("browse.search.resultsTitle")}</IconText>
              {model()!.pageData.query ? ` ${t("browse.search.resultsFor", { query: decodeEntities(model()!.pageData.query) })}` : ""}{" "}
              <span class="ds-muted ds-results-summary">
                {(() => {
                  const p = model()!.pageData;
                  const pages = { page: p.currentPage, totalPages: p.totalPages };
                  return p.items.length === 1
                    ? t("browse.search.resultsSummarySingle", pages)
                    : t("browse.search.resultsSummary", { count: p.items.length, ...pages });
                })()}
              </span>
            </div>
            <ChapterTagsToggle />
          </div>

          <Show when={model()!.pageData.items.length === 0}>
            <EmptyState style="padding:24px;text-align:center;">
              <div class="ds-empty-title">
                <IconText icon={<SearchIcon />}>{t("browse.search.noResults")}</IconText>
              </div>
              <div class="ds-text-11">
                {t("browse.search.noResultsHint")}
              </div>
            </EmptyState>
          </Show>

          <Show when={model()!.pageData.items.length > 0}>
            <Show when={model()!.blMode === "hide" && blacklistedRows().length > 0}>
              <BlacklistNotice
                count={blacklistedRows().length}
                noun="result"
                showHidden={showHidden()}
                onToggle={() => setShowHidden(!showHidden())}
              />
              <Show when={showHidden()}>
                <div class="ds-stack-6 ds-mb-8">
                  <For each={blacklistedRows()}>{renderResultRow}</For>
                </div>
              </Show>
            </Show>

            <Show
              when={(model()!.blMode === "hide" || model()!.blMode === "ghost") && normalRows().length === 0 && blacklistedRows().length > 0}
            >
              <div class="ds-muted ds-empty-muted">
                {t("browse.search.emptyBlacklist")}
              </div>
            </Show>

            <Show when={(model()!.blMode === "hide" || model()!.blMode === "ghost") && normalRows().length > 0}>
              <For each={normalRows()}>{renderResultRow}</For>
            </Show>

            <Show when={model()!.blMode === "warn"}>
              <For each={resultRows()}>{renderResultRow}</For>
            </Show>
          </Show>

          <Show when={model()!.pageData.totalPages > 1}>
            <Pager
              totalPages={model()!.pageData.totalPages}
              currentPage={model()!.pageData.currentPage}
              onPage={(p) => pane.goToPage(p)}
              cssText="margin-top:12px;justify-content:flex-end;"
            />
          </Show>
        </Show>

        <Show when={pane.error() !== undefined}>
          <ErrorRetryRow
            message={t("browse.search.searchError", { msg: paneErrorText() })}
            onRetry={() => pane.reload()}
          />
        </Show>
      </div>

      {triggerWarning.host}
      {addToCol.host}
    </div>
  );
}
