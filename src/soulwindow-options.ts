/**
 * SoulWindow options, shared by the Vite plugin (pre-paint boot script in vite.config.ts) and the
 * runtime controller (src/stores/theme.ts). Pure data: vite.config.ts loads this file in Node.
 *
 * Adding a theme: add an entry here and a `:root[data-theme="<id>"]` token block in src/styles/themes/.
 */
import { AERO_THEME, DEFAULT_THEMES, type SoulWindowOptions } from "soulwindow/runtime";

export const THEMES = {
  ...DEFAULT_THEMES,
  // SoulWindow's opt-in Aero theme (soulwindow/css/themes/aero.css); DynastyReader's own Aero
  // chrome is in src/styles/themes/aero.css.
  aero: AERO_THEME,
} as const satisfies SoulWindowOptions["themes"];

export const SOULWINDOW_OPTIONS = {
  // "ds-" keeps the theme and accent users already saved (ds-theme, ds-accent-color).
  storagePrefix: "ds-",
  metaId: "ds-theme-color-meta",
  themes: THEMES,
  // Aero was called "windows7" here before it moved into SoulWindow; a saved "windows7" opens as Aero.
  themeAliases: { windows7: "aero" },
  density: "comfortable",
  // SoulWindow's layout switch: Auto, Desktop, Mobile (Apple HIG sizes) or Mobile dense (the older,
  // denser phone layout). The choice is saved as ds-layout; an older ds-ui-mode is read when nothing
  // newer is saved, and its "mobile" becomes Mobile dense, so nobody's pick changes under them.
  // The layout sets all sizes, so density stays "comfortable".
  layout: "auto",
} as const satisfies SoulWindowOptions;
