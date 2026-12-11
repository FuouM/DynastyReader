/** Platform sniffing that does not depend on the window size. */

export const isAndroid = (): boolean => {
  if (typeof window !== "undefined" && Boolean(window.AndroidThemeBridge)) {
    return true;
  }
  if (typeof navigator === "undefined") return false;
  return /Android/i.test(navigator.userAgent || "");
};

export const isNativeMobileDevice = (): boolean => {
  if (isAndroid()) return true;
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  const isIPad = /Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1;
  return /iPhone|iPad|iPod|Mobile|Silk|BlackBerry|Opera Mini|IEMobile/i.test(ua) || isIPad;
};
