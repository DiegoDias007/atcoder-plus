export const FIREFOX_GECKO_ID = "{0ba620ff-cc14-4e97-9bfa-273ac2614aaa}";
export const FIREFOX_MIN_VERSION = "140.0";

export function createFirefoxManifest(chromeManifest) {
  const manifest = structuredClone(chromeManifest);
  manifest.icons = { 48: "icon.svg", 96: "icon.svg" };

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
      ...manifest.browser_specific_settings?.gecko,
      id: FIREFOX_GECKO_ID,
      strict_min_version: FIREFOX_MIN_VERSION,
      data_collection_permissions: {
        required: ["browsingActivity", "websiteContent"],
      },
    },
  };

  return manifest;
}
