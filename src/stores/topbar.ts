/**
 * Reactive top-bar store for the dynasty-scans plugin (Solid port).
 *
 * Replaces the imperative DOM writes in `src/topbar.ts`. The `<Topbar/>`
 * component consumes these signals; views publish through the same API names
 * (`setTitle`, `showBanner`, `setActions`).
 */

import { createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { debounce } from "@solid-primitives/scheduled";

export const [banner, setBanner] = createSignal<string | null>(null);
export const [bannerAction, setBannerAction] = createSignal<(() => void) | null>(null);

export const dismissBanner = debounce(() => {
  setBanner(null);
  setBannerAction(null);
}, 4000);

/** Renders the current view's top-bar actions. A function, not an element: the Topbar calls it
 * inside its own tree, so the components it creates have an owner (an effect's apply phase,
 * where views publish their actions, has none in Solid 2). */
export type ActionsContent = (() => JSX.Element) | null;

const [actionsRender, setActionsRender] = createSignal<ActionsContent>(null);
export const actions = actionsRender;
export function setActions(render: ActionsContent): void {
  setActionsRender(() => render);
}
export const [title, setTitle] = createSignal<string>("Browse");

export interface ShowBannerOptions {
  onClick?: () => void;
}

/** Shows a transient error/info banner in the top navigation bar. */
export function showBanner(message: string, options?: ShowBannerOptions): void {
  setBanner(message);
  setBannerAction(() => (options?.onClick ?? null));
  dismissBanner();
}

