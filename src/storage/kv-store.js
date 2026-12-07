/**
 * Unified key-value storage wrapper that prefers Chrome's isolated async
 * `chrome.storage.local` (10 MB quota, off the main thread, separate from
 * atcoder.jp's 5 MB localStorage) and falls back cleanly to a synchronous
 * `localStorage`-like implementation (used in Node tests and non-extension contexts).
 */
export function createKvStore({ chromeStorage = undefined, localStorageImpl = undefined } = {}) {
  // If the caller explicitly injected a `localStorageImpl` without an explicit
  // `chromeStorage`, honor the injected storage (e.g. unit tests).
  const resolvedChromeStorage =
    chromeStorage !== undefined
      ? chromeStorage
      : localStorageImpl !== undefined
        ? null
        : typeof chrome !== "undefined" && chrome?.storage?.local
          ? chrome.storage.local
          : null;

  const resolvedLocalStorage =
    localStorageImpl !== undefined
      ? localStorageImpl
      : !resolvedChromeStorage && typeof localStorage !== "undefined"
        ? localStorage
        : null;

  if (resolvedChromeStorage) {
    return {
      isAsync: true,
      async getMany(keys) {
        if (!Array.isArray(keys) || keys.length === 0) return {};
        try {
          return await new Promise((resolve) => {
            resolvedChromeStorage.get(keys, (items) => {
              if (typeof chrome !== "undefined" && chrome?.runtime?.lastError) {
                resolve({});
                return;
              }
              resolve(items && typeof items === "object" ? items : {});
            });
          });
        } catch (_) {
          return {};
        }
      },
      async get(key) {
        const items = await this.getMany([key]);
        return Object.prototype.hasOwnProperty.call(items, key) ? items[key] : null;
      },
      async set(key, value) {
        try {
          return await new Promise((resolve) => {
            resolvedChromeStorage.set({ [key]: value }, () => {
              if (typeof chrome !== "undefined" && chrome?.runtime?.lastError) {
                resolve(false);
                return;
              }
              resolve(true);
            });
          });
        } catch (_) {
          return false;
        }
      },
      async remove(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        if (list.length === 0) return;
        try {
          await new Promise((resolve) => {
            resolvedChromeStorage.remove(list, () => resolve());
          });
        } catch (_) {
          // Ignore storage errors
        }
      },
      getSync() {
        return null;
      },
      setSync() {
        return false;
      },
      removeSync() {},
    };
  }

  function getSync(key) {
    if (!resolvedLocalStorage) return null;
    try {
      const raw = resolvedLocalStorage.getItem(key);
      if (raw == null) return null;
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function setSync(key, value) {
    if (!resolvedLocalStorage) return false;
    try {
      resolvedLocalStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (_) {
      return false;
    }
  }

  function removeSync(key) {
    if (!resolvedLocalStorage) return;
    try {
      resolvedLocalStorage.removeItem?.(key);
    } catch (_) {
      // Ignore storage errors
    }
  }

  return {
    isAsync: false,
    async getMany(keys) {
      const result = {};
      for (const key of keys || []) {
        const val = getSync(key);
        if (val !== null) {
          result[key] = val;
        }
      }
      return result;
    },
    async get(key) {
      return getSync(key);
    },
    async set(key, value) {
      return setSync(key, value);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        removeSync(key);
      }
    },
    getSync,
    setSync,
    removeSync,
  };
}

/**
 * Remove legacy cache keys from `atcoder.jp`'s `localStorage` once migrated to
 * `chrome.storage.local`, freeing quota on the origin.
 */
export function cleanupLegacyLocalStorage(prefixes, exactKeys = []) {
  if (typeof window === "undefined" || typeof localStorage === "undefined" || !localStorage) return;
  try {
    const exactSet = new Set(exactKeys);
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (exactSet.has(key) || prefixes.some((p) => key.startsWith(p))) {
        toRemove.push(key);
      }
    }
    for (const key of toRemove) {
      localStorage.removeItem(key);
    }
  } catch (_) {
    // Ignore storage access errors
  }
}
