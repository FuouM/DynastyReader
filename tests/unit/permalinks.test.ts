import { describe, expect, it } from "vitest";
import { splitMdxPermalinks } from "../../src/lib/permalinks";

describe("splitMdxPermalinks", () => {
  it("strips the prefix from MangaDex ids and keeps the rest unchanged, in order", () => {
    expect(splitMdxPermalinks(["b", "mdx:2", "local:x", "mdx:1", "a"])).toEqual({
      mdxIds: ["2", "1"],
      others: ["b", "local:x", "a"],
    });
  });

  it("returns empty lists for no input", () => {
    expect(splitMdxPermalinks([])).toEqual({ mdxIds: [], others: [] });
  });
});
