// The phones and tablets a tab can be shown as while a site is tested, and
// what a tab is set to from one browser_open to the next. The ids and sizes are
// the app's own pane presets (src-tauri/src/pane.rs `SCREENS`), so "iphone"
// names the same screen in both.

/** Each device's screen in CSS pixels, as the real one reports it. */
const DEVICES = {
  iphone: { width: 390, height: 844, ios: true },
  "iphone-pro-max": { width: 440, height: 956, ios: true },
  "iphone-se": { width: 375, height: 667, ios: true },
  ipad: { width: 768, height: 1024, ios: true, tablet: true },
  pixel: { width: 412, height: 915 },
  "galaxy-s24": { width: 360, height: 780 },
  "galaxy-a": { width: 384, height: 832 },
  "galaxy-tab": { width: 800, height: 1280, tablet: true },
};

export const DEVICE_IDS = ["desktop", ...Object.keys(DEVICES)];

/**
 * What the page is told it runs in. An Apple device is Safari on iOS; an
 * Android one is Chrome on Android at this browser's own version, so it never
 * claims a build that does not exist. A tablet drops "Mobile", which is what
 * sites read to serve their tablet layout.
 */
function identity(device, ownUserAgent) {
  if (device.ios) {
    const what = device.tablet ? "iPad; CPU OS 18_5 like Mac OS X" : "iPhone; CPU iPhone OS 18_5 like Mac OS X";
    return {
      userAgent: `Mozilla/5.0 (${what}) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1`,
      platform: device.tablet ? "iPad" : "iPhone",
    };
  }
  const version = /Chrome\/([\d.]+)/.exec(String(ownUserAgent || ""))?.[1] || "124.0.0.0";
  const major = version.split(".")[0];
  return {
    userAgent: `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}${device.tablet ? "" : " Mobile"} Safari/537.36`,
    platform: "Android",
    // What navigator.userAgentData and the Sec-CH-UA headers say; without it they would still say desktop.
    userAgentMetadata: {
      platform: "Android",
      platformVersion: "14.0.0",
      architecture: "",
      model: "Pixel 8",
      mobile: !device.tablet,
      brands: [
        { brand: "Chromium", version: major },
        { brand: "Google Chrome", version: major },
      ],
    },
  };
}

/**
 * The debugger commands that show a tab as the device `id`; with no device (or
 * one this version does not know) they take every override back.
 */
export function deviceCommands(id, ownUserAgent) {
  const device = DEVICES[id];
  if (!device) {
    return [
      ["Emulation.clearDeviceMetricsOverride", {}],
      ["Emulation.setUserAgentOverride", { userAgent: "" }],
      ["Emulation.setTouchEmulationEnabled", { enabled: false }],
    ];
  }
  return [
    // Scale 0 keeps the display's own, so nothing is resampled and a screenshot stays light.
    ["Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: true }],
    ["Emulation.setUserAgentOverride", identity(device, ownUserAgent)],
    ["Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }],
  ];
}

/**
 * What a tab is set to after a browser_open: {device?, check?}. An open that
 * names neither leaves both as they were, so a test keeps its phone view and
 * its checks from page to page; "desktop" and `check: false` end them.
 */
export function nextMode(stored = {}, args = {}) {
  const asked = typeof args.device === "string" ? args.device.trim().toLowerCase() : "";
  if (asked && !DEVICE_IDS.includes(asked)) {
    throw new Error(`there is no device view "${asked}"; the choices are ${DEVICE_IDS.join(", ")}`);
  }
  const device = asked ? (asked === "desktop" ? "" : asked) : stored.device;
  const mode = {};
  if (device) mode.device = device;
  if (typeof args.check === "boolean" ? args.check : stored.check) mode.check = true;
  return mode;
}
