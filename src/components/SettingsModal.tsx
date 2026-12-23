/**
 * Settings modal dialog for DynastyReader.
 * Orchestrates modular settings sections:
 * - Display & Scaling
 * - Tag Blacklist
 * - Reading & Cache
 * - Keyboard Shortcuts (drill-down subpage)
 * - Storage & Cache Management
 * - About DynastyReader & Updater
 */

import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Modal, Icon, IconText, Button, GroupBox } from "soulwindow/solid";
import { t } from "../i18n";
import { SETTINGS_SECTIONS, SettingsSidebar, type SettingsSectionId } from "./settings/settings-shared";
import { DisplaySettings } from "./settings/DisplaySettings";
import { BlacklistSettings } from "./settings/BlacklistSettings";
import { ReaderSettings } from "./settings/ReaderSettings";
import { HotkeysSection } from "./settings/HotkeySettings";
import { StorageSettings } from "./settings/StorageSettings";
import { AdvancedSettings } from "./settings/AdvancedSettings";
import { AboutSettings } from "./settings/AboutSettings";

type SettingsSubpageId = "hotkeys" | "advanced";
type SettingsPage = "main" | SettingsSubpageId;

/** Section on the main page whose button drills down into a subpage. */
function SubpageBanner(props: {
  page: SettingsSubpageId;
  icon: string;
  title: string;
  label: string;
  buttonText: string;
  onOpen: (page: SettingsSubpageId) => void;
}) {
  return (
    <GroupBox id={`ds-settings-sec-${props.page}`} title={<IconText icon={<Icon name={props.icon} />}>{props.title}</IconText>}>
      <div class="ds-row-between">
        <div class="ds-label">
          {props.label}
        </div>
        <Button
          class=""
          id={`ds-settings-open-${props.page}`}
          style="font-size:11px;padding:3px 10px;flex-shrink:0;display:inline-flex;align-items:center;gap:4px;"
          icon={<Icon name={props.icon} />}
          text={props.buttonText}
          onClick={() => props.onOpen(props.page)}
        />
      </div>
    </GroupBox>
  );
}

/** Drill-down page with a back button and a short notice above its content. */
function SettingsSubpage(props: { notice: string; onBack: () => void; children: JSX.Element }) {
  return (
    <div class="ds-settings-subpage">
      <div class="ds-settings-subpage-header">
        <Button
          class="ds-btn-sm"
          style="display:inline-flex;align-items:center;gap:4px;font-weight:600;"
          icon={<Icon name="arrow-left" />}
          text={t("settings.backToSettings")}
          onClick={props.onBack}
        />
        <span class="ds-muted">
          {props.notice}
        </span>
      </div>
      <div class="ds-settings-subpage-content">
        {props.children}
      </div>
    </div>
  );
}

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  initialPage?: SettingsPage;
  initialSection?: SettingsSectionId;
}

export function SettingsModal(props: SettingsModalProps) {
  const [currentPage, setCurrentPage] = createSignal<SettingsPage>("main");
  const [activeSection, setActiveSection] = createSignal<SettingsSectionId>("display");

  let contentRef: HTMLDivElement | undefined;
  let isProgrammaticScroll = false;
  let scrollTimer: number | null = null;

  createEffect(
    () => (props.open ? { section: props.initialSection ?? "display", page: props.initialPage ?? "main" } : null),
    (open) => {
      if (!open) {
        setCurrentPage("main");
        return;
      }
      setActiveSection(open.section);
      setCurrentPage(open.page);
    },
  );


  const scrollToSection = (id: SettingsSectionId): void => {
    if (currentPage() !== "main") {
      setCurrentPage("main");
    }
    setActiveSection(id);
    if (!contentRef) return;
    const target = contentRef.querySelector(`#ds-settings-sec-${id}`) as HTMLElement | null;
    if (target) {
      isProgrammaticScroll = true;
      if (scrollTimer !== null) clearTimeout(scrollTimer);
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      scrollTimer = window.setTimeout(() => {
        isProgrammaticScroll = false;
      }, 400);
    }
  };

  onCleanup(() => {
    if (scrollTimer) window.clearTimeout(scrollTimer);
  });

  const handleScroll = (): void => {
    if (isProgrammaticScroll || !contentRef) return;
    const containerRect = contentRef.getBoundingClientRect();

    let currentId: SettingsSectionId = SETTINGS_SECTIONS[0]?.id ?? "display";
    for (const sec of SETTINGS_SECTIONS) {
      const el = contentRef.querySelector(`#ds-settings-sec-${sec.id}`) as HTMLElement | null;
      if (el) {
        const relativeTop = el.getBoundingClientRect().top - containerRect.top;
        if (relativeTop <= 60) {
          currentId = sec.id;
        }
      }
    }
    setActiveSection(currentId);
  };

  return (
    <Modal
      open={props.open}
      id="ds-settings-modal-backdrop"
      title={
        <>
          <IconText icon={<Icon name="gear-fill" />}>{t("settings.title")}</IconText>
        </>
      }
      width={680}
      onClose={props.onClose}
      footer={
        <div class="ds-modal-footer-end">
          <button type="button" class="win-button primary ds-modal-done" id="ds-settings-done-btn" onClick={props.onClose}>
            {t("settings.done")}
          </button>
        </div>
      }
    >
      <Show when={currentPage() === "main"}>
        <div class="ds-settings-layout">
          <SettingsSidebar
            activeSection={activeSection()}
            onSelect={scrollToSection}
          />

          <div class="ds-settings-content" ref={contentRef} onScroll={handleScroll}>
            <DisplaySettings />
            <BlacklistSettings onClose={props.onClose} />
            <ReaderSettings />

            <SubpageBanner
              page="hotkeys"
              icon="keyboard"
              title={t("settings.sections.hotkeys")}
              label={t("settings.hotkeys.bannerTitle")}
              buttonText={t("settings.openHotkeysModal")}
              onOpen={setCurrentPage}
            />

            <StorageSettings onClose={props.onClose} />

            <SubpageBanner
              page="advanced"
              icon="sliders"
              title={t("settings.sections.advanced")}
              label={t("settings.advanced.bannerTitle")}
              buttonText={t("settings.advanced.openAdvancedButton")}
              onOpen={setCurrentPage}
            />

            <AboutSettings />
          </div>
        </div>
      </Show>

      <Show when={currentPage() === "hotkeys"}>
        <SettingsSubpage notice={t("settings.hotkeys.autoSavedNotice")} onBack={() => setCurrentPage("main")}>
          <HotkeysSection active={props.open && currentPage() === "hotkeys"} />
        </SettingsSubpage>
      </Show>

      <Show when={currentPage() === "advanced"}>
        <SettingsSubpage notice={t("settings.advanced.subpageNotice")} onBack={() => setCurrentPage("main")}>
          <AdvancedSettings />
        </SettingsSubpage>
      </Show>
    </Modal>
  );
}
