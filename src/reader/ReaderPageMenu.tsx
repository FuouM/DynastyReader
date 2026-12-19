/**
 * Page actions opened by holding a page (touch) or right-clicking it (mouse):
 * copy the page image to the clipboard, or save it where the user picks in the
 * system save dialog (a content URI on Android, which plugin-fs writes through).
 */

import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { Button, Modal } from "soulwindow/solid";
import type { ReaderSession } from "./reader-session";
import { ClipboardIcon, DownloadIcon } from "../components/icons";
import { pageImageBytes, pageImagePng } from "../ipc";
import { writeClipboardPng } from "../lib/clipboard";
import { showBanner } from "../stores/topbar";
import { errorMessage } from "../utils/formatting";
import { t } from "../i18n";
import { log } from "../utils/log";

export function ReaderPageMenu(props: { session: ReaderSession; index: number; onClose: () => void }) {
  const s = props.session;
  // The menu is rebuilt for each page it opens on, so the index is fixed for its lifetime.
  const page = props.index + 1;

  const copy = (): void => {
    const p = s.cachedPages[0][props.index];
    if (!p) return;
    props.onClose();
    // Started inside the click so the clipboard still sees the user gesture.
    writeClipboardPng(pageImagePng(p)).then(
      () => showBanner(t("reader.session.pageMenu.copied", { page })),
      (err: unknown) => {
        log.warn("reader-page-menu", "copy page failed:", err);
        showBanner(t("reader.session.pageMenu.copyError", { msg: errorMessage(err) }));
      },
    );
  };

  const save = async (): Promise<void> => {
    const p = s.cachedPages[0][props.index];
    if (!p) return;
    props.onClose();
    // Cached pages always carry their image extension (see pageOutputPath).
    const ext = p.slice(p.lastIndexOf(".") + 1).toLowerCase();
    const stem = `${s.chapterTitle() || s.permalink} p${String(page).padStart(3, "0")}`.replace(/[\\/:*?"<>|]+/g, "_");
    try {
      const target = await saveDialog({
        defaultPath: `${stem}.${ext}`,
        filters: [{ name: t("reader.session.pageMenu.imageFilter"), extensions: [ext] }],
      });
      if (target === null) return;
      await writeFile(target, new Uint8Array(await pageImageBytes(p)));
      showBanner(t("reader.session.pageMenu.saved", { page }));
    } catch (err) {
      log.warn("reader-page-menu", "save page failed:", err);
      showBanner(t("reader.session.pageMenu.saveError", { msg: errorMessage(err) }));
    }
  };

  return (
    <Modal open sheet width={320} title={t("reader.session.pageMenu.title", { page })} onClose={props.onClose}>
      <div class="ds-page-menu">
        <Button icon={<ClipboardIcon />} text={t("reader.session.pageMenu.copy")} onClick={copy} />
        <Button icon={<DownloadIcon />} text={t("reader.session.pageMenu.save")} onClick={() => void save()} />
      </div>
    </Modal>
  );
}
