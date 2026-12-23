/**
 * MangaDex backing for the Browse search tab: runs the filtered search and supplies the
 * series and tag typeahead suggestions.
 */

import { log } from "../utils/log";
import { MANGADEX_UUID_REGEX } from "../providers/mangadex/api/constants";
import { getTags, searchManga, searchAuthors, searchScanlationGroups } from "../providers/mangadex/api/manga";
import { formatMangaTitle, getMangaAuthors, getMangaAuthorEntities } from "../providers/mangadex/mapping";
import type { SearchResultItem, SearchResultPage } from "../types/api";
import type { SearchFilters } from "./useSearchFilters";

const MANGADEX_DOUJIN_TAG = "b13b2a48-c720-44a9-9c77-39c9979373fb";
const MANGADEX_ANTHOLOGY_TAG = "51d83883-4103-437c-b4b1-731cb73d786c";
const MANGADEX_ONESHOT_TAG = "0234a31e-a729-4e28-9d6a-3f87c4966b9e";

/** Single-page MangaDex author or scanlation-group listing. */
function entityPage(
  kind: SearchResultItem["kind"],
  permalinkPrefix: string,
  matches: { id: string; attributes: { name: string } }[],
  query: string,
): SearchResultPage {
  const items: SearchResultItem[] = matches.map((m) => ({
    kind,
    title: m.attributes.name,
    permalink: `${permalinkPrefix}:${m.id}`,
    tags: [],
  }));
  return { items, currentPage: 1, totalPages: 1, query };
}

export async function searchMangaDex(
  filters: Pick<SearchFilters, "q" | "classes" | "withTags" | "withoutTags" | "sort">,
  page: number,
): Promise<SearchResultPage> {
  const { q, classes, withTags, withoutTags, sort } = filters;
  const selected = classes();
  if (selected.has("Author")) {
    const authorMatches = await searchAuthors(q() || "", 20);
    return entityPage("author", "mdx-author", authorMatches, q() || "Authors");
  }
  if (selected.has("Scanlator")) {
    const groupMatches = await searchScanlationGroups(q() || "", 20);
    return entityPage("scanlator", "mdx-group", groupMatches, q() || "Scanlators");
  }

  const includedTags: string[] = [];
  const excludedTags: string[] = [];
  const authorIds: string[] = [];
  let scanlatorGroupId: string | undefined;

  if (selected.has("Doujin")) includedTags.push(MANGADEX_DOUJIN_TAG);
  if (selected.has("Anthology")) includedTags.push(MANGADEX_ANTHOLOGY_TAG);
  if (selected.has("Chapter")) includedTags.push(MANGADEX_ONESHOT_TAG);

  const currentWith = withTags();
  const currentWithout = withoutTags();

  if (currentWith.length > 0 || currentWithout.length > 0) {
    try {
      const allTags = await getTags();
      const tagMap = new Map<string, string>();
      for (const t of allTags) {
        const enName = t.attributes?.name?.en?.toLowerCase();
        if (enName) tagMap.set(enName, t.id);
        for (const val of Object.values(t.attributes?.name || {})) {
          if (val) tagMap.set(val.toLowerCase(), t.id);
        }
      }
      for (const t of currentWith) {
        const lower = t.toLowerCase();
        if (t.startsWith("mdx-author:")) {
          authorIds.push(t.slice("mdx-author:".length));
        } else if (t.startsWith("mdx-group:")) {
          scanlatorGroupId = t.slice("mdx-group:".length);
        } else if (tagMap.has(lower)) {
          includedTags.push(tagMap.get(lower)!);
        } else if (t.startsWith("mdx-tag:")) {
          includedTags.push(t.slice("mdx-tag:".length));
        } else if (MANGADEX_UUID_REGEX.test(t)) {
          includedTags.push(t);
        } else {
          try {
            const [authorMatches, groupMatches] = await Promise.all([
              searchAuthors(t, 1),
              searchScanlationGroups(t, 1),
            ]);
            if (authorMatches[0]) {
              authorIds.push(authorMatches[0].id);
            } else if (groupMatches[0]) {
              scanlatorGroupId = groupMatches[0].id;
            }
          } catch {}
        }
      }
      for (const t of currentWithout) {
        const lower = t.toLowerCase();
        if (tagMap.has(lower)) {
          excludedTags.push(tagMap.get(lower)!);
        } else if (t.startsWith("mdx-tag:")) {
          excludedTags.push(t.slice("mdx-tag:".length));
        } else if (MANGADEX_UUID_REGEX.test(t)) {
          excludedTags.push(t);
        }
      }
    } catch (e) {
      log.warn("browse-search", "failed to resolve MangaDex tags:", e);
    }
  }

  const currentSort = sort();
  const order: Record<string, "asc" | "desc"> = {};
  if (currentSort === "name") {
    order.title = "asc";
  } else if (currentSort === "created_at") {
    order.createdAt = "desc";
  } else if (currentSort === "released_on") {
    order.latestUploadedChapter = "desc";
  } else if (q()) {
    order.relevance = "desc";
  } else {
    order.latestUploadedChapter = "desc";
  }

  const mdxRes = await searchManga({
    title: q() || undefined,
    includedTags: includedTags.length > 0 ? includedTags : undefined,
    excludedTags: excludedTags.length > 0 ? excludedTags : undefined,
    authorOrArtist: authorIds.length === 1 ? authorIds[0] : undefined,
    authors: authorIds.length > 1 ? authorIds : undefined,
    group: scanlatorGroupId,
    order,
    limit: 20,
    offset: (page - 1) * 20,
  });
  const totalPages = Math.max(1, Math.ceil((mdxRes.total ?? 0) / 20));
  const items: SearchResultItem[] = (mdxRes.data || []).map((m) => {
    const authorEntities = getMangaAuthorEntities(m);
    const firstAuthor = authorEntities[0];
    const legacyAuthors = getMangaAuthors(m);
    return {
      kind: "series",
      title: formatMangaTitle(m),
      permalink: `mdx:${m.id}`,
      author: firstAuthor
        ? { name: firstAuthor.name, permalink: `mdx-author:${firstAuthor.id}` }
        : (legacyAuthors[0] ? { name: legacyAuthors[0], permalink: `mdx-author:${legacyAuthors[0]}` } : undefined),
      tags: (m.attributes.tags || []).map((t) => ({
        type: "Tag",
        name: t.attributes?.name?.en || t.id,
        permalink: `mdx-tag:${t.id}`,
      })),
    };
  });
  return {
    items,
    currentPage: page,
    totalPages,
    query: q() || currentWith.join(", "),
  };
}

/** Series title suggestions. */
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

/** Tag suggestions, topped up with matching authors and groups when few tags match. */
export async function suggestMangaDexTags(query: string): Promise<Array<{ name: string; type: string }>> {
  try {
    const allTags = await getTags();
    const qLower = query.toLowerCase().trim();
    const matches: Array<{ name: string; type: string }> = [];
    for (const t of allTags) {
      const name = t.attributes?.name?.en || Object.values(t.attributes?.name || {})[0] || "";
      if (name && (!qLower || name.toLowerCase().includes(qLower))) {
        matches.push({ name, type: "Tag" });
      }
    }
    if (matches.length < 5 && qLower.length >= 2) {
      try {
        const [authors, groups] = await Promise.all([
          searchAuthors(qLower, 5),
          searchScanlationGroups(qLower, 3),
        ]);
        for (const a of authors) {
          if (a.attributes?.name && !matches.some((m) => m.name === a.attributes.name)) {
            matches.push({ name: a.attributes.name, type: "Author" });
          }
        }
        for (const g of groups) {
          if (g.attributes?.name && !matches.some((m) => m.name === g.attributes.name)) {
            matches.push({ name: g.attributes.name, type: "Scanlator" });
          }
        }
      } catch {}
    }
    return matches.slice(0, 10);
  } catch {
    return [];
  }
}
