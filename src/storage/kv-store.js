export function createKvStore({ chromeStorage = undefined, localStorageImpl = undefined } = {}) {
  const cs =
    chromeStorage !== undefined
      ? chromeStorage
      : localStorageImpl !== undefined
        ? null
        : typeof chrome !== "undefined" && chrome?.storage?.local
          ? chrome.storage.local
          : null;

  const ls =
    localStorageImpl !== undefined
      ? localStorageImpl
      : !cs && typeof localStorage !== "undefined"
        ? localStorage
        : null;

  if (cs) {
    const getMany = (keys) => {
      if (!Array.isArray(keys) || keys.length === 0) return Promise.resolve({});
      return new Promise((resolve) => {
        try {
          cs.get(keys, (items) => {
            if (typeof chrome !== "undefined" && chrome?.runtime?.lastError) return resolve({});
            resolve(items && typeof items === "object" ? items : {});
          });
        } catch {
          resolve({});
        }
      });
    };
    return {
      isAsync: true,
      getMany,
      async get(key) {
        const items = await getMany([key]);
        return Object.prototype.hasOwnProperty.call(items, key) ? items[key] : null;
      },
      set(key, value) {
        return new Promise((resolve) => {
          try {
            cs.set({ [key]: value }, () =>
              resolve(!(typeof chrome !== "undefined" && chrome?.runtime?.lastError))
            );
          } catch {
            resolve(false);
          }
        });
      },
      remove(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        if (list.length === 0) return Promise.resolve();
        return new Promise((resolve) => {
          try {
            cs.remove(list, () => resolve());
          } catch {
            resolve();
          }
        });
      },
      getSync: () => null,
      setSync: () => false,
      removeSync: () => {},
    };
  }

  const getSync = (key) => {
    if (!ls) return null;
    try {
      const raw = ls.getItem(key);
      return raw == null ? null : JSON.parse(raw);
    } catch {
      return null;
    }
  };
  const setSync = (key, value) => {
    if (!ls) return false;
    try {
      ls.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  };
  const removeSync = (key) => {
    try {
      ls?.removeItem?.(key);
    } catch {}
  };

  return {
    isAsync: false,
    async getMany(keys) {
      const out = {};
      for (const k of keys || []) {
        const v = getSync(k);
        if (v !== null) out[k] = v;
      }
      return out;
    },
    async get(key) {
      return getSync(key);
    },
    async set(key, value) {
      return setSync(key, value);
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) removeSync(k);
    },
    getSync,
    setSync,
    removeSync,
  };
}

export function cleanupLegacyLocalStorage(prefixes, exactKeys = []) {
  if (typeof window === "undefined" || typeof localStorage === "undefined" || !localStorage) return;
  try {
    const exact = new Set(exactKeys);
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (exact.has(key) || prefixes.some((p) => key.startsWith(p)))) toRemove.push(key);
    }
    for (const key of toRemove) localStorage.removeItem(key);
  } catch {}
}
