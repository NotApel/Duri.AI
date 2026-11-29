// Detection photos kept on the phone (Cache Storage) for offline viewing.
// Keys are stable per farmer/detection/photo, because the real image URLs are
// signed links that change and expire.
import { API_URL } from "./api";
import { fetchDetectionImages } from "./detectionApi";
import { IMAGE_CACHE, currentFarmerId } from "./offlineStore";

// Stop saving as soon as this farmer logs out (or another farmer logs in),
// even if a background download is still running.
const stillSignedIn = (farmerId) => currentFarmerId() === String(farmerId);

const MAX_SAVED_PHOTOS = 200;
const PREFETCH_PER_EVENT = 2;

// Accepts the backend format (id/path/url/sequence/isSelected) and the DB
// format (image_id/image_path/sequence_number/is_selected).
export function normalizeImages(rows, apiUrl = API_URL) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row, index) => {
      const imagePath =
        row.url || row.path || row.image_path || row.image_url || "";
      if (!imagePath) return null;
      // Full URLs (Supabase Storage) are used as-is; others are API paths.
      const imageUrl = /^https?:\/\//.test(imagePath)
        ? imagePath
        : `${apiUrl.replace(/\/$/, "")}${imagePath.startsWith("/") ? "" : "/"}${imagePath}`;
      return {
        id: row.image_id ?? row.id ?? index + 1,
        sequence: row.sequence_number ?? row.sequence ?? index + 1,
        url: imageUrl,
        isSelected: row.is_selected ?? row.isSelected ?? index === 0,
      };
    })
    .filter(Boolean);
}

const available = () => typeof caches !== "undefined";
const photoKey = (farmerId, eventId, sequence) =>
  new URL(
    `/offline-photo/${farmerId}/${eventId}/${sequence}`,
    window.location.origin,
  ).href;

async function prune(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_SAVED_PHOTOS) return;
  // Drop the photos of the oldest detections (lowest IDs) first.
  const byAge = keys
    .map((request) => ({
      request,
      eventId: Number(new URL(request.url).pathname.split("/")[3]) || 0,
    }))
    .sort((a, b) => a.eventId - b.eventId);
  for (const { request } of byAge.slice(0, keys.length - MAX_SAVED_PHOTOS))
    await cache.delete(request);
}

// Saves the given photos of one detection if they are not saved yet.
export async function savePhotos(farmerId, eventId, images) {
  if (!available() || !farmerId || !stillSignedIn(farmerId)) return;
  let added = 0;
  for (const image of images) {
    const key = photoKey(farmerId, eventId, image.sequence);
    if (await caches.match(key, { cacheName: IMAGE_CACHE })) continue;
    try {
      const response = await fetch(image.url, {
        mode: "cors",
        referrerPolicy: "no-referrer",
      });
      const type = response.headers.get("content-type") || "";
      if (!response.ok || !type.startsWith("image/")) continue;
      const blob = await response.blob();
      if (!stillSignedIn(farmerId)) return;
      const cache = await caches.open(IMAGE_CACHE);
      await cache.put(
        key,
        new Response(blob, {
          headers: { "Content-Type": type },
        }),
      );
      added += 1;
    } catch {
      /* No signal or the storage host refused: try again next time. */
    }
  }
  if (added) {
    await prune(await caches.open(IMAGE_CACHE));
    window.dispatchEvent(new Event("duriai:offline-changed"));
  }
}

// Background download of the first photos of the newest detections.
export async function prefetchPhotos(farmerId, events) {
  if (!available() || !farmerId) return;
  for (const event of events) {
    if (!stillSignedIn(farmerId)) return;
    if (await caches.match(photoKey(farmerId, event.id, 1), { cacheName: IMAGE_CACHE }))
      continue;
    try {
      const rows = await fetchDetectionImages(event.id);
      await savePhotos(
        farmerId,
        event.id,
        normalizeImages(rows).slice(0, PREFETCH_PER_EVENT),
      );
    } catch {
      /* Skip this detection; it is retried on the next refresh. */
    }
  }
}

// Returns { [sequence]: objectURL } for photos of this detection saved here.
export async function savedPhotos(farmerId, eventId, images) {
  if (!available() || !farmerId) return {};
  const cache = await caches.open(IMAGE_CACHE);
  const found = {};
  for (const image of images) {
    const response = await cache.match(
      photoKey(farmerId, eventId, image.sequence),
    );
    if (response) found[image.sequence] = URL.createObjectURL(await response.blob());
  }
  return found;
}
