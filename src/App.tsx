/**
 * Solid app shell for the dynasty-scans plugin. Port of `src/index.ts` +
 * `src/router.ts` persistent-pane routing:
 *
 *   #app
 *     └─ #ds-root (zoom bound to uiScale)
 *          ├─ <Topbar/>
 *          └─ #ds-view
 *               ├─ #ds-pane-browse   (persistent)
 *               ├─ #ds-pane-library  (persistent)
 *               └─ #ds-pane-dynamic  (reader / series / cache / blacklist)
 *
 * Persistent panes keep their DOM alive across tab switches; the dynamic pane
 * remounts per route.
 */

import { createEffect, lazy, onCleanup, Show, Loading, Errored, type Component } from "solid-js";
import { Dynamic } from "@solidjs/web";
import { makeEventListener } from "@solid-primitives/event-listener";
import { route, routeTitle, navigate, isPersistentView, canGoBack, goBack } from "./stores/router";
import { setTitle } from "./stores/topbar";
import { uiScale } from "./stores/ui-scale";
import { isMobile } from "./stores/platform";
import { sw } from "./stores/theme";
import { Topbar } from "./components/Topbar";
import { BottomNav } from "./components/BottomNav";
import { GlobalShortcuts } from "./hotkeys/GlobalShortcuts";
import { HotkeyCheatsheetModal } from "./components/HotkeyCheatsheetModal";
import { BrowseView } from "./browse/BrowseView";
import { LibraryView } from "./library/LibraryView";
import { Loading as Spinner, ErrorRetryRow, setLabels } from "soulwindow/solid";
import { errorMessage } from "./utils/formatting";
import { t, getRandomLoadingMessage } from "./i18n";
import type { ViewName, Route } from "./types/routes";
import { isHideStatusBarEnabled } from "./reader/settings";
import { syncReaderStatusBar } from "./utils/status-bar";

const SeriesView = lazy(() => import("./series/SeriesView").then((m) => ({ default: m.SeriesView })));
const ReaderView = lazy(() => import("./reader/ReaderView").then((m) => ({ default: m.ReaderView })));
const CacheView = lazy(() => import("./cache/CacheView").then((m) => ({ default: m.CacheView })));
const BlacklistView = lazy(() => import("./blacklist/BlacklistView").then((m) => ({ default: m.BlacklistView })));
const viewComponents: Record<ViewName, Component<{ route: Route }>> = {
  browse: () => null,
  library: () => null,
  series: () => <SeriesView />,
  reader: (p) => <ReaderView route={p.route} />,
  cache: () => <CacheView />,
  blacklist: () => <BlacklistView />,
  whitelist: () => <BlacklistView initialTab="whitelist" />,
};

export function App() {
  // SoulWindow components say a few words of their own; follow the active locale.
  createEffect(
    () => ({
      close: t("common.close"),
      clear: t("common.clear"),
      retry: t("common.retry"),
      delete: t("common.delete"),
      confirm: t("common.confirm"),
      expandSection: t("common.expandSection"),
      collapseSection: t("common.collapseSection"),
      loading: t("common.loadingLabel"),
    }),
    (labels) => {
      setLabels(labels);
    },
  );
  createEffect(
    () => routeTitle(route()),
    (title) => {
      setTitle(title);
    },
  );
  createEffect(
    () => isMobile(),
    (mobile) => {
      if (typeof document !== "undefined") {
        if (mobile) {
          document.documentElement.setAttribute("data-mobile", "1");
          document.body.setAttribute("data-mobile", "1");
        } else {
          document.documentElement.removeAttribute("data-mobile");
          document.body.removeAttribute("data-mobile");
        }
    }
    sw.setDensity(mobile ? "touch" : "comfortable");
    },
  );
  createEffect(
    () => ({ inReader: route().view === "reader", hidePref: isHideStatusBarEnabled() }),
    ({ inReader, hidePref }) => {
      syncReaderStatusBar(inReader, hidePref);
    },
  );

  onCleanup(() => {
    syncReaderStatusBar(false, false);
    if (typeof document !== "undefined") {
      document.documentElement.removeAttribute("data-mobile");
      document.body.removeAttribute("data-mobile");
    }
  });

  // Window listeners: makeEventListener removes them when the app unmounts (it registers an
  // onCleanup, so it runs in the component body, not in onSettled).
  {
    const handleBack = (ev: Event) => {
      ev.preventDefault();
      if (canGoBack()) goBack();
    };
    makeEventListener(window, "popstate", handleBack);
    makeEventListener(window, "t-back-button", handleBack);
    makeEventListener(document, "backbutton", handleBack);
    makeEventListener(window, "ds-navigate", (ev: Event) => {
      const customEv = ev as CustomEvent<Route>;
      if (customEv.detail) {
        navigate(customEv.detail);
      }
    });
    // Touch taps leave Chromium's emulated :hover on the tapped element. Every
    // `:hover` selector is gated on `html:not([data-input="touch"])` at build
    // time (vite.config.ts `touchSafeHover`), so track the last pointer type here.
    const syncInputModality = (ev: PointerEvent) => {
      if (ev.pointerType === "touch") document.documentElement.dataset.input = "touch";
      else if (ev.pointerType === "mouse") delete document.documentElement.dataset.input;
    };
    makeEventListener(window, "pointerdown", syncInputModality, { capture: true, passive: true });
    makeEventListener(window, "pointermove", syncInputModality, { capture: true, passive: true });
    // Clear sticky focus on touch release for mobile
    const handleTouchRelease = () => {
      if (
        document.activeElement instanceof HTMLElement &&
        document.activeElement.tagName !== "INPUT" &&
        document.activeElement.tagName !== "TEXTAREA" &&
        document.activeElement.tagName !== "SELECT"
      ) {
        document.activeElement.blur();
      }
    };
    makeEventListener(window, "touchend", handleTouchRelease, { passive: true });
    makeEventListener(window, "touchcancel", handleTouchRelease, { passive: true });
  }
  return (
    <div
      id="ds-root"
      data-mobile={isMobile() ? "1" : undefined}
      style={{
        ...(uiScale() !== 1.0 ? { zoom: String(uiScale()) } : {}),
        "--ds-ui-scale": String(uiScale()),
      }}
    >
      <GlobalShortcuts />
      <HotkeyCheatsheetModal />
      <a href="#ds-main-content" class="ds-skip-link">{t("common.skipToContent")}</a>
      <Topbar />
      <main id="ds-main-content" tabindex={-1}>
      <div id="ds-view">
        <Errored
          fallback={(err, reset) => (
            <div class="ds-flex-center ds-fill ds-p-8">
              <ErrorRetryRow message={errorMessage(err())} onRetry={reset} />
            </div>
          )}
        >
          <div id="ds-pane-browse" class={{ "ds-pane-hidden": route().view !== "browse" }}>
            <BrowseView />
          </div>
          <div id="ds-pane-library" class={{ "ds-pane-hidden": route().view !== "library" }}>
            <LibraryView />
          </div>
          <Show when={!isPersistentView()}>
            <div id="ds-pane-dynamic" class={{ "ds-pane-dynamic--reader": route().view === "reader" }}>
              <Loading fallback={<Spinner message={getRandomLoadingMessage()} />}>
                <Dynamic component={viewComponents[route().view]} route={route()} />
              </Loading>
            </div>
          </Show>
        </Errored>
      </div>
      </main>
      <BottomNav />
    </div>
  );
}