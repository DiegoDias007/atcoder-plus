export const FIREFOX_GECKO_ID = "atcoder-plus@diegodias007.github.io";
export const FIREFOX_MIN_VERSION = "140.0";

export function createFirefoxManifest(chromeManifest, { addonId = FIREFOX_GECKO_ID } = {}) {
  const manifest = structuredClone(chromeManifest);

  if (manifest.background?.service_worker) {
    const serviceWorker = manifest.background.service_worker;
    const restBackground = Object.fromEntries(
      Object.entries(manifest.background).filter(([key]) => key !== "service_worker")
    );
    manifest.background = {
      ...restBackground,
      scripts: [serviceWorker],
    };
  }

  manifest.browser_specific_settings = {
    ...manifest.browser_specific_settings,
    gecko: {
      id: addonId,
      strict_min_version: FIREFOX_MIN_VERSION,
      data_collection_permissions: {
        required: ["none"],
      },
      ...manifest.browser_specific_settings?.gecko,
    },
  };

  return manifest;
}
