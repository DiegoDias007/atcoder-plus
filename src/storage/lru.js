export function createLruStore({ kvStore, indexKey, keyForId, maxEntries, onEvict } = {}) {
  let indexCache = null;

  function loadIndex() {
    if (Array.isArray(indexCache)) return indexCache;
    const raw = kvStore.getSync(indexKey);
    indexCache = Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : [];
    return indexCache;
  }

  function hydrateIndex(raw) {
    if (Array.isArray(raw)) {
      indexCache = raw.filter((id) => typeof id === "string");
    } else if (!Array.isArray(indexCache)) {
      indexCache = [];
    }
  }

  function touchMemory(id) {
    const prev = loadIndex();
    if (prev[prev.length - 1] === id && prev.length <= maxEntries) {
      return { index: prev, evicted: [], changed: false };
    }
    const index = prev.filter((x) => x !== id);
    index.push(id);
    const evicted = [];
    while (index.length > maxEntries) {
      const old = index.shift();
      if (old && old !== id) {
        evicted.push(old);
        onEvict?.(old);
      }
    }
    indexCache = index;
    return { index: [...index], evicted, changed: true };
  }

  function popOldest(excludeId) {
    const index = loadIndex();
    const idx = index.findIndex((x) => x !== excludeId);
    if (idx === -1) return null;
    const [old] = index.splice(idx, 1);
    onEvict?.(old);
    return { old, index: [...index] };
  }

  function writeSync(id, value) {
    const key = keyForId(id);
    let stored = false;
    for (let i = 0; i <= maxEntries; i++) {
      if (kvStore.setSync(key, value)) {
        stored = true;
        break;
      }
      const popped = popOldest(id);
      if (!popped) break;
      kvStore.removeSync(keyForId(popped.old));
      kvStore.setSync(indexKey, popped.index);
    }
    if (!stored) return false;
    const { index, evicted, changed } = touchMemory(id);
    for (const old of evicted) kvStore.removeSync(keyForId(old));
    if (changed) kvStore.setSync(indexKey, index);
    return true;
  }

  async function writeAsync(id, value) {
    const key = keyForId(id);
    let stored = false;
    for (let i = 0; i <= maxEntries; i++) {
      if (await kvStore.set(key, value)) {
        stored = true;
        break;
      }
      const popped = popOldest(id);
      if (!popped) break;
      await kvStore.remove(keyForId(popped.old));
      await kvStore.set(indexKey, popped.index);
    }
    if (!stored) return false;
    const { index, evicted, changed } = touchMemory(id);
    if (evicted.length > 0) await kvStore.remove(evicted.map(keyForId));
    if (changed) await kvStore.set(indexKey, index);
    return true;
  }

  return { hydrateIndex, writeSync, writeAsync };
}
