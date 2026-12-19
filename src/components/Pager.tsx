/**
 * Reusable pagination widget for Browse and Library views. Port of `pager.ts`.
 * Icon-only First, Previous, Page N of Total with Jump-to-Page input & Go, Next, and Last.
 */

import { createSignal, Show } from "solid-js";

import { t } from "../i18n";
import { layout } from "../stores/platform";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronDoubleLeftIcon,
  ChevronDoubleRightIcon,
  CheckIcon,
} from "./icons";
import { Button } from "soulwindow/solid";

export interface PagerProps {
  totalPages: number;
  currentPage: number;
  onPage: (p: number) => void;
  cssText?: string;
}

export function Pager(props: PagerProps) {
  // Writable, and reset whenever the current page changes.
  const [jumpValue, setJumpValue] = createSignal<string>(() => String(props.currentPage));

  const doJump = (): void => {
    const target = parseInt(jumpValue(), 10);
    if (!isNaN(target)) {
      const clamped = Math.max(1, Math.min(props.totalPages, target));
      if (clamped !== props.currentPage) {
        props.onPage(clamped);
      }
    }
  };

  return (
    <div
      class="ds-pager-widget"
      style={props.cssText}
    >
      <Button
        class="ds-btn-icon"
        title={t("dialogs.pager.firstPage")}
        disabled={props.currentPage <= 1}
        onClick={() => props.onPage(1)}
        icon={<ChevronDoubleLeftIcon />}
      />
      <Button
        class="ds-btn-icon"
        title={t("dialogs.pager.prevPage")}
        disabled={props.currentPage <= 1}
        onClick={() => props.onPage(props.currentPage - 1)}
        icon={<ChevronLeftIcon />}
      />

      <form
        class="ds-pager-row"
        onSubmit={(ev) => {
          ev.preventDefault();
          doJump();
        }}
      >
        <span class="ds-progress-text ds-pager-label">
          {t("dialogs.pager.pageLabel")}
        </span>
        <input
          type="number"
          min="1"
          max={String(Math.max(1, props.totalPages))}
          value={jumpValue()}
          class="input-field ds-pager-input"
          enterkeyhint="go"
          aria-label={t("dialogs.pager.jumpPrompt")}
          title={t("dialogs.pager.jumpPrompt")}
          onInput={(ev) => setJumpValue((ev.target as HTMLInputElement).value)}
          onKeyDown={(ev) => {
            if (ev.key === "Enter" || ev.keyCode === 13 || ev.which === 13) {
              ev.preventDefault();
              doJump();
            }
          }}
        />
        <span class="ds-progress-text ds-pager-label">
          {t("dialogs.pager.ofTotal", { total: props.totalPages })}
        </span>
        {/* The "Mobile" layout submits with the keyboard's Go key and needs the room for the arrows. */}
        <Show when={layout() !== "mobile"}>
          <Button
            type="submit"
            class="ds-btn-icon ds-pager-go-btn"
            icon={<CheckIcon size={12} />}
            title={t("dialogs.pager.jumpButton")}
            aria-label={t("dialogs.pager.jumpButton")}
          />
        </Show>
      </form>

      <Button
        class="ds-btn-icon"
        title={t("dialogs.pager.nextPage")}
        disabled={props.currentPage >= props.totalPages}
        onClick={() => props.onPage(props.currentPage + 1)}
        icon={<ChevronRightIcon />}
      />
      <Button
        class="ds-btn-icon"
        title={t("dialogs.pager.lastPage", { total: props.totalPages })}
        disabled={props.currentPage >= props.totalPages}
        onClick={() => props.onPage(props.totalPages)}
        icon={<ChevronDoubleRightIcon />}
      />
    </div>
  );
}