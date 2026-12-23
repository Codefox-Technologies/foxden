/** The browser string is reduced, in memory, to three coarse words, and goes no further. */

export type Device = "desktop" | "phone" | "tablet" | "other";
export type Browser = "chrome" | "safari" | "firefox" | "edge" | "samsung" | "opera" | "other";
export type System = "windows" | "macos" | "ios" | "android" | "linux" | "chromeos" | "other";
export interface DeviceWords {
  device: Device;
  browser: Browser;
  os: System;
}

export function deviceOf(userAgent: string | null | undefined): DeviceWords {
  const ua = (userAgent ?? "").toLowerCase();
  const os: System = /iphone|ipad|ipod/.test(ua)
    ? "ios"
    : /android/.test(ua)
      ? "android"
      : /cros/.test(ua)
        ? "chromeos"
        : /windows/.test(ua)
          ? "windows"
          : /mac os x|macintosh/.test(ua)
            ? "macos"
            : /linux|x11/.test(ua)
              ? "linux"
              : "other";
  const browser: Browser = /samsungbrowser/.test(ua)
    ? "samsung"
    : /edg(e|a|ios)?\//.test(ua)
      ? "edge"
      : /opr\/|opera/.test(ua)
        ? "opera"
        : /firefox|fxios/.test(ua)
          ? "firefox"
          : /chrome|crios|chromium/.test(ua)
            ? "chrome"
            : /safari/.test(ua)
              ? "safari"
              : "other";
  const device: Device = /smart-?tv|smarttv|hbbtv|appletv|googletv|web0s|tizen|playstation|xbox|nintendo/.test(ua)
    ? "other"
    : /ipad|tablet|kindle|silk|playbook/.test(ua) || (/android/.test(ua) && !/mobile/.test(ua))
      ? "tablet"
      : /mobi|iphone|ipod|phone/.test(ua)
        ? "phone"
        : os === "other"
          ? "other"
          : "desktop";
  return { device, browser, os };
}
