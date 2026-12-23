const MDX_PREFIX = "mdx:";

/** Splits permalinks into bare MangaDex ids (prefix removed) and everything else, keeping order. */
export function splitMdxPermalinks(permalinks: string[]): { mdxIds: string[]; others: string[] } {
  const mdxIds: string[] = [];
  const others: string[] = [];
  for (const p of permalinks) {
    if (p.startsWith(MDX_PREFIX)) mdxIds.push(p.slice(MDX_PREFIX.length));
    else others.push(p);
  }
  return { mdxIds, others };
}
