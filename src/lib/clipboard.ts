/**
 * Clipboard access that works inside the Tauri WebView.
 *
 * `navigator.clipboard.readText()` is blocked in the app's WebViews (WebView2
 * denies the clipboard-read permission, Android WebView has no read support), so
 * the Paste buttons did nothing. Inside Tauri, go through
 * `tauri-plugin-clipboard-manager`; in a plain browser (Vite preview, tests) fall
 * back to the async Clipboard API.
 */
import { readText as tauriReadText, writeText as tauriWriteText } from "@tauri-apps/plugin-clipboard-manager";

const inTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Reads plain text from the system clipboard. Throws when it cannot be read. */
export async function readClipboardText(): Promise<string> {
  if (inTauri()) return (await tauriReadText()) ?? "";
  if (typeof navigator === "undefined" || !navigator.clipboard?.readText) {
    throw new Error("Clipboard read is not supported here");
  }
  return await navigator.clipboard.readText();
}

/** Writes plain text to the system clipboard. Throws when it cannot be written. */
export async function writeClipboardText(text: string): Promise<void> {
  if (inTauri()) return tauriWriteText(text);
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    throw new Error("Clipboard write is not supported here");
  }
  await navigator.clipboard.writeText(text);
}

/**
 * Writes a PNG image to the clipboard through the WebView's async Clipboard API
 * (the Tauri clipboard plugin cannot write images on Android or iOS). Call it
 * straight from the click handler: the bytes may still be loading, and
 * `ClipboardItem` takes the promise so the click still counts as the user
 * gesture the browser requires. Throws when the clipboard refuses the image.
 */
export async function writeClipboardPng(png: Promise<ArrayBuffer>): Promise<void> {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
    throw new Error("Copying images is not supported here");
  }
  const blob = png.then((bytes) => new Blob([bytes], { type: "image/png" }));
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}
