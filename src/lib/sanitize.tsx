/**
 * Sanitized description helpers — extracted from `SeriesHeader.tsx` (P3-B).
 * Whitelist-based HTML sanitizer for series descriptions; keeps `<p>`, `<br>`,
 * `<a>`, `<b>/<strong>`, `<i>/<em>` and strips everything else to prevent XSS
 * while preserving readable formatting.
 */

import { createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import { decodeEntities } from "../utils/formatting";
import { openExternal } from "../api/navigation";

const DISCARDED_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "textarea",
  "iframe",
  "object",
  "embed",
  "svg",
  "canvas",
  "form",
  "input",
  "button",
  "select",
]);


function renderSanitizedNodes(nodes: Node[]): JSX.Element[] {
  const out: JSX.Element[] = [];
  for (const node of nodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = decodeEntities(node.textContent || "");
      if (text) out.push(text);
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const htmlEl = node as HTMLElement;
      const tag = htmlEl.tagName.toLowerCase();
      if (DISCARDED_TAGS.has(tag)) {
        continue;
      }
      const kids = () => renderSanitizedNodes(Array.from(htmlEl.childNodes));
      if (tag === "p") {
        const children = kids();
        if (children.length > 0) out.push(<p class="ds-series-desc-p">{children}</p>);
      } else if (tag === "br") {
        out.push(<br />);
      } else if (tag === "a") {
        const href = htmlEl.getAttribute("href") || "";
        const text = decodeEntities(htmlEl.textContent?.trim() || "");
        // Scheme-validate before rendering: javascript:/file:/custom protocols
        // must never reach openExternal (Tauri shell open → OS handler).
        const safeHref = /^https?:\/\//i.test(href) ? href : "";
        if (safeHref) {
          out.push(
            <a
              class="ds-external-link"
              title={safeHref}
              onClick={(ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                void openExternal(safeHref);
              }}
            >
              {text && text !== safeHref ? `${text} — ${safeHref}` : safeHref}
            </a>,
          );
        } else {
          out.push(text);
        }
      } else if (tag === "b" || tag === "strong") {
        out.push(<strong>{kids()}</strong>);
      } else if (tag === "i" || tag === "em") {
        out.push(<em>{kids()}</em>);
      } else {
        out.push(...kids());
      }
    }
  }
  return out;
}

export function SanitizedDescription(props: { html: string }): JSX.Element {
  const nodes = createMemo<JSX.Element[]>(() => {
    if (!props.html) return [];
    const parser = new DOMParser();
    const doc = parser.parseFromString(props.html, "text/html");
    return renderSanitizedNodes(Array.from(doc.body.childNodes));
  });

  return <div class="ds-series-desc">{nodes()}</div>;
}

