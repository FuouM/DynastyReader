/**
 * Reader viewport: the strip container + per-page slots (direct in scroll /
 * single-paged mode, wrapped into `.ds-spread-slot` slides in spread mode),
 * plus the IntersectionObserver preloader and HUD overlays.
 *
 * Touch & mouse gestures are delegated to `useReaderGestures.ts`.
 * Overscroll and Tap-zone HUDs are delegated to their dedicated components.
 */

import { createEffect, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { ReaderSession } from "./reader-session";
import { useReader } from "./reader-context";
import { spreadIndexOf } from "./reader-spread";
import { getPrefetchBuffer, isReaderPrefetchEnabled } from "./settings";
import { useReaderGestures } from "./useReaderGestures";
import {
  ReaderOverscrollOverlay,
  ReaderTapZoneGuide,
  ReaderDirectionHint,
} from "./ReaderOverlays";
import { ReaderPageMenu } from "./ReaderPageMenu";
export function ReaderViewport(props: { session?: ReaderSession; children?: JSX.Element }) {
  const s = useReader(props.session);
  const { tapZoneGuide, overscrollGesture, directionHintTick, pageMenu, closePageMenu } = useReaderGestures(s);


  // Warm upcoming cached images across page turns & scrolling
  createEffect(
    (): [number, string][] => {
    if (!isReaderPrefetchEnabled()) return [];
    const cur = s.currentIndex();
    const isSpread = s.isSpread();
    const spreads = s.spreads();
    const cached = s.cachedPages[0];
    const isHoriz = s.isHorizontal();
    const toWarm = new Set<number>();
    if (isHoriz && isSpread && spreads.length > 0) {
      const curSpread = spreadIndexOf(spreads, cur);
      for (const p of spreads[curSpread + 1]?.pageIndices ?? []) toWarm.add(p);
      for (const p of spreads[curSpread + 2]?.pageIndices ?? []) toWarm.add(p);
      if (curSpread > 0) {
        for (const p of spreads[curSpread - 1]?.pageIndices ?? []) toWarm.add(p);
      }
    } else {
      const lookahead = Math.max(getPrefetchBuffer(), isHoriz ? 6 : 4);
      for (let i = cur + 1; i <= Math.min(s.pages().length - 1, cur + lookahead); i++) {
        if (cached[i]) toWarm.add(i);
      }
      if (cur > 0 && cached[cur - 1]) toWarm.add(cur - 1);
    }
    const probes: [number, string][] = [];
    for (const idx of toWarm) {
      const p = cached[idx];
      if (!p) continue;
      if (s.pageDimensions[0][idx]) continue;
      probes.push([idx, p]);
    }
    return probes;
    },
    (probes) => {
      for (const [idx, p] of probes) s.probePageDimensions(idx, p);
    },
  );

  return (
    <div
      id="ds-reader-viewport"
      ref={(el) => {
        s.viewportEl = el;
      }}
      class={{
        horizontal: s.isHorizontal(),
        rtl: s.isHorizontal() && s.direction() === "rtl",
        ltr: s.isHorizontal() && s.direction() === "ltr",
      }}
    >
      {props.children}

      <Show when={overscrollGesture()}>
        {(g) => (
          <ReaderOverscrollOverlay
            gesture={g()}
            isHorizontal={s.isHorizontal()}
            readingDirection={s.direction()}
            currentPermalink={s.permalink}
          />
        )}
      </Show>

      <Show when={tapZoneGuide()}>
        {(guide) => (
          <ReaderTapZoneGuide
            guide={guide()}
            readingDirection={s.direction()}
          />
        )}
      </Show>

      <Show when={pageMenu()} keyed>
        {(menu) => <ReaderPageMenu session={s} index={menu.index} onClose={closePageMenu} />}
      </Show>

      <ReaderDirectionHint
        isHorizontal={s.isHorizontal()}
        readingDirection={s.direction()}
        pageIndex={s.currentIndex()}
        permalink={s.permalink}
        triggerTick={directionHintTick()}
      />
    </div>
  );
}
