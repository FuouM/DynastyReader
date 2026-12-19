import type { Accessor } from "solid-js";
import { createRoot } from "solid-js";
import { createConnectivitySignal } from "@solid-primitives/connectivity";
import type { LayoutPref } from "soulwindow/runtime";
import { useSoulWindow } from "soulwindow/solid/store";
import { sw } from "./theme";

/**
 * Layout. SoulWindow owns the switch (saved as `ds-layout`, applied as `data-layout` on <html>
 * before first paint): "auto", "desktop", "mobile" (Apple HIG sizes) or "mobile-dense" (the older,
 * denser phone layout). theme.ts adds DynastyReader's native-app rule.
 */
export type UiMode = LayoutPref;

export { isAndroid, isNativeMobileDevice } from "../utils/device";

// App-lifetime subscription: the root is never disposed.
const layoutSignals = createRoot(() => useSoulWindow(sw));

/** The saved choice: "auto" follows the device and window width; the others force a layout. */
export const uiMode: Accessor<UiMode> = layoutSignals.layoutPref;

export const setUiMode = (mode: UiMode): void => {
  sw.setLayout(mode);
};

/** The layout on screen: "desktop", "mobile" or "mobile-dense" ("auto" already resolved). */
export const layout = layoutSignals.layout;

/** True while either mobile layout ("mobile" or "mobile-dense") is on screen. */
export const isMobile: Accessor<boolean> = layoutSignals.isMobile;

/** Reactive signal for whether the webview has a network connection. */
export const isOnline = createConnectivitySignal();
