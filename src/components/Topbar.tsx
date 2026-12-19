import { createSignal, lazy, Show, Loading } from "solid-js";
import { Portal } from "@solidjs/web";
import { makeEventListener } from "@solid-primitives/event-listener";
import { route, navigate, switchProvider, closeSessionMangaTab, isInMangaView, sessionTab } from "../stores/router";
import { title, banner, bannerAction, dismissBanner, actions } from "../stores/topbar";
import { activeDownloadCount, downloadSpeedBps } from "../stores/download";
import { formatSpeed, decodeEntities } from "../utils/formatting";
import { isMobile, isOnline, setUiMode } from "../stores/platform";
import { activeProvider, type ContentProvider } from "../stores/provider";
import { uiScale } from "../stores/ui-scale";
import { t } from "../i18n";
import { HistoryNavButtons } from "./HistoryDropdown";
import {
  StorageIcon,
  DoublePageIcon,
  CloseIcon,
  RefreshIcon,
  SettingsIcon,
  DownloadIcon,
} from "./icons";
import { Select, Button, SegmentedSwitch, Icon } from "soulwindow/solid";
import type { SettingsSectionId } from "./settings/settings-shared";
import type { OpenSettingsDetail } from "../hotkeys/GlobalShortcuts";
const SettingsModal = lazy(() => import("./SettingsModal").then((m) => ({ default: m.SettingsModal })));
export function Topbar() {
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [settingsPage, setSettingsPage] = createSignal<"main" | "hotkeys" | "advanced">("main");
  const [settingsSection, setSettingsSection] = createSignal<SettingsSectionId | undefined>(undefined);
  makeEventListener(window, "ds-open-settings", (ev: Event) => {
    const custom = ev as CustomEvent<OpenSettingsDetail | undefined>;
    setSettingsPage(custom.detail?.page ?? "main");
    setSettingsSection(custom.detail?.section);
    setSettingsOpen(true);
  });
  makeEventListener(window, "ds-open-source-switcher", () => {
    const el = document.getElementById("ds-source-select") as HTMLSelectElement | null;
    el?.focus();
    el?.showPicker?.();
  });

  return (
    <>
      <div id="ds-topbar">
        <div id="ds-topbar-main">
          <SegmentedSwitch<"browse" | "library">
            id="ds-view-switch"
            value={route().view === "library" ? "library" : "browse"}
            onChange={(val) => navigate({ view: val })}
            options={[
              {
                id: "ds-tab-browse",
                value: "browse",
                icon: <Icon name="compass" />,
                text: route().view === "reader" ? undefined : t("topbar.browse"),
                title: t("topbar.browseRecent"),
              },
              {
                id: "ds-tab-library",
                value: "library",
                icon: <StorageIcon />,
                text: route().view === "reader" ? undefined : t("topbar.library"),
                title: t("topbar.library"),
              },
            ]}
          />
          <HistoryNavButtons />
          <Show when={sessionTab()}>
            {(tab) => (
              <button
                type="button"
                class={["win-button ds-nav-tab ds-session-tab", { active: isInMangaView() }]}
                title={tab().title}
                onClick={() => navigate(tab().route)}
              >
                <DoublePageIcon />
                <span class="ds-truncate">{decodeEntities(tab().title)}</span>
                <CloseIcon
                  class="ds-tab-close"
                  title={t("topbar.closeTabTooltip")}
                  onClick={(ev: MouseEvent) => {
                    ev.stopPropagation();
                    closeSessionMangaTab();
                  }}
                />
              </button>
            )}
          </Show>
          <span id="ds-title">
            {title()}
          </span>
          <div id="ds-topbar-right">
            <Show when={actions()}>
              {(render) => <div id="ds-actions">{render()()}</div>}
            </Show>
            <div id="ds-topbar-tools">
              <Show when={!isOnline()}>
                <span
                  class="win-button ds-offline-pill"
                  id="ds-topbar-offline-pill"
                  title={t("topbar.offlineTooltip")}
                  aria-label={t("topbar.offlineTooltip")}
                >
                  <Icon name="wifi-off" />
                  <span class="ds-offline-text">{t("topbar.offline")}</span>
                </span>
              </Show>
              <Show when={activeDownloadCount() > 0}>
                <button
                  type="button"
                  class="win-button"
                  id="ds-topbar-downloads-btn"
                  onClick={() => navigate({ view: "browse", browseTab: "downloaded" })}
                  title={t("topbar.downloadsInProgressTooltip")}
                >
                  <DownloadIcon />
                  <span>{activeDownloadCount()}</span>
                  <Show when={downloadSpeedBps() > 0}>
                    <span class="ds-topbar-download-speed ds-muted">{formatSpeed(downloadSpeedBps())}</span>
                  </Show>
                </button>
              </Show>
              <Select<ContentProvider>
                id="ds-source-select"
                class="ds-source-select"
                aria-label={t("topbar.sourceSwitcherTooltip")}
                title={t("topbar.sourceSwitcherTooltip")}
                value={activeProvider()}
                onChange={(val) => switchProvider(val)}
                options={[
                  { value: "dynasty", label: "Dynasty" },
                  { value: "mangadex", label: "MangaDex" },
                ]}
              />
              {/* On phones each feed has its own refresh button; no full page reload in the bar. */}
              <Show when={!isMobile() && route().view !== "reader" && route().view !== "cache" && route().view !== "blacklist"}>
                <Button
                  class="ds-btn-icon"
                  id="ds-page-refresh-btn"
                  icon={<RefreshIcon />}
                  title={t("topbar.refreshPageTooltip")}
                  onClick={() => window.location.reload()}
                />
              </Show>
              {/* Quick switch to the touch layout; on mobile it lives at the top of Settings > Display. */}
              <Show when={!isMobile()}>
                <Button
                  class="ds-btn-icon"
                  id="ds-layout-toggle-btn"
                  icon={<Icon name="phone" />}
                  title={t("topbar.mobileLayoutTooltip")}
                  aria-label={t("topbar.mobileLayoutTooltip")}
                  onClick={() => setUiMode("mobile")}
                />
              </Show>
              <Button
                class="ds-btn-icon"
                id="ds-settings-btn"
                icon={<SettingsIcon />}
                title={t("topbar.settingsTooltip")}
                onClick={() => {
                  setSettingsPage("main");
                  setSettingsSection(undefined);
                  setSettingsOpen(true);
                }}
              />
            </div>
          </div>
        </div>
      </div>
      <Show when={settingsOpen()}>
        <Loading>
          <SettingsModal
            open={settingsOpen()}
            onClose={() => setSettingsOpen(false)}
            initialPage={settingsPage()}
            initialSection={settingsSection()}
          />
        </Loading>
      </Show>
      <Show when={banner() !== null}>
        <Portal mount={document.body}>
          <div
            id="ds-banner"
            role="status"
            aria-live="polite"
            class={{ "ds-banner--mobile": isMobile(), "ds-banner--clickable": !!bannerAction() }}
            style={{
              ...(uiScale() !== 1.0 ? { zoom: String(uiScale()) } : {}),
              ...(bannerAction() ? { cursor: "pointer" } : {}),
            }}
            onClick={() => {
              const action = bannerAction();
              if (action) {
                action();
                dismissBanner();
              }
            }}
          >
            {banner()}
          </div>
        </Portal>
      </Show>
    </>
  );
}
