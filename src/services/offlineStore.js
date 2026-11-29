// Offline mode: data the farmer has already loaded is kept on this phone so the
// app keeps working without signal in the orchard.
//
// - Server reads (GET) are saved per farmer in IndexedDB and served back when
//   the network is unavailable (see apiRequest in api.js).
// - Detection photos are saved in Cache Storage (see offlineImages.js).
// - Feedback given offline waits in IndexedDB until it can be sent
//   (see feedbackQueue.js).
// Everything is removed when the farmer logs out.
const DB_NAME = "duriai-offline";
const DB_VERSION = 1;
export const IMAGE_CACHE = "duriai-photos-v1";

let opening;
function db() {
  if (typeof indexedDB === "undefined")
    return Promise.reject(new Error("Offline storage is not available."));
  opening ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("responses"))
        database.createObjectStore("responses");
      if (!database.objectStoreNames.contains("feedback"))
        database.createObjectStore("feedback");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      opening = undefined;
      reject(request.error || new Error("Offline storage could not open."));
    };
  });
  return opening;
}

async function run(store, mode, action) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, mode);
    const request = action(transaction.objectStore(store));
    let result;
    if (request) request.onsuccess = () => (result = request.result);
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = transaction.onabort = () =>
      reject(transaction.error || new Error("Offline storage failed."));
  });
}

export function currentFarmerId() {
  try {
    const id = JSON.parse(localStorage.getItem("farmer") || "null")?.farmer_id;
    return /^\d+$/.test(String(id)) ? String(id) : null;
  } catch {
    return null;
  }
}

// ---- Saved server responses -------------------------------------------------
const responseKey = (farmerId, path) => `${farmerId}|${path}`;

export async function saveResponse(path, body) {
  const farmerId = currentFarmerId();
  if (!farmerId) return;
  await run("responses", "readwrite", (store) =>
    store.put({ body, savedAt: new Date().toISOString() }, responseKey(farmerId, path)),
  ).catch(() => {});
}

export async function readResponse(path) {
  const farmerId = currentFarmerId();
  if (!farmerId) return null;
  return (
    (await run("responses", "readonly", (store) =>
      store.get(responseKey(farmerId, path)),
    ).catch(() => null)) || null
  );
}

// ---- Feedback waiting to be sent -------------------------------------------
const feedbackKey = (farmerId, eventId) => `${farmerId}|${eventId}`;

export async function queueFeedback(farmerId, eventId, entry) {
  await run("feedback", "readwrite", (store) =>
    store.put(
      { ...entry, farmerId: String(farmerId), eventId: String(eventId) },
      feedbackKey(farmerId, eventId),
    ),
  );
}

export async function listQueuedFeedback(farmerId) {
  const all =
    (await run("feedback", "readonly", (store) => store.getAll()).catch(
      () => [],
    )) || [];
  return all.filter((entry) => entry.farmerId === String(farmerId));
}

export async function removeQueuedFeedback(farmerId, eventId) {
  await run("feedback", "readwrite", (store) =>
    store.delete(feedbackKey(farmerId, eventId)),
  ).catch(() => {});
}

// ---- Housekeeping ----------------------------------------------------------
export async function clearOfflineData() {
  await Promise.all([
    run("responses", "readwrite", (store) => store.clear()).catch(() => {}),
    run("feedback", "readwrite", (store) => store.clear()).catch(() => {}),
    typeof caches !== "undefined"
      ? caches.delete(IMAGE_CACHE).catch(() => {})
      : null,
  ]);
  window.dispatchEvent(new Event("duriai:offline-changed"));
}

export async function offlineSummary(farmerId) {
  const prefix = `${farmerId}|`;
  const entries = await run("responses", "readonly", (store) =>
    store.getAll(),
  ).catch(() => []);
  const keys = await run("responses", "readonly", (store) =>
    store.getAllKeys(),
  ).catch(() => []);
  let lastSaved = null;
  (keys || []).forEach((key, index) => {
    if (String(key).startsWith(prefix)) {
      const savedAt = entries[index]?.savedAt;
      if (savedAt && (!lastSaved || savedAt > lastSaved)) lastSaved = savedAt;
    }
  });
  let photos = 0;
  if (typeof caches !== "undefined") {
    const cache = await caches.open(IMAGE_CACHE).catch(() => null);
    photos = cache
      ? (await cache.keys()).filter((request) =>
          new URL(request.url).pathname.startsWith(`/offline-photo/${farmerId}/`),
        ).length
      : 0;
  }
  return {
    lastSaved,
    photos,
    queued: (await listQueuedFeedback(farmerId)).length,
  };
}
