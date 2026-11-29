// Sends feedback that was given without signal, once the phone is back online.
// Each detection has at most one waiting entry (the farmer's latest answer).
import { submitFeedback } from "./detectionApi";
import {
  listQueuedFeedback,
  queueFeedback,
  removeQueuedFeedback,
} from "./offlineStore";

export { listQueuedFeedback, queueFeedback, removeQueuedFeedback };

// A request that never reached the server (no signal, timeout, server down)
// keeps the entry waiting. Anything the server answered is final.
export const isNetworkFailure = (error) =>
  !error?.status || error.status >= 500;

let sending = null;

// Returns { sent: [{ entry, result }], failed: [{ entry, message }] }.
export function sendQueuedFeedback(farmerId) {
  sending ||= (async () => {
    const sent = [];
    const failed = [];
    try {
      for (const entry of await listQueuedFeedback(farmerId)) {
        if (entry.error) continue; // needs the farmer's attention first
        try {
          const result = await submitFeedback(entry.eventId, {
            farmerId,
            label: entry.label,
            categoryId: entry.categoryId || "",
            comment: entry.comment,
            image: entry.image,
          });
          await removeQueuedFeedback(farmerId, entry.eventId);
          sent.push({ entry, result });
        } catch (error) {
          if (isNetworkFailure(error)) break; // still offline: try later
          if (error.status === 409) {
            // Feedback for this detection already exists on the server.
            await removeQueuedFeedback(farmerId, entry.eventId);
            sent.push({ entry, result: null });
            continue;
          }
          const message =
            error.message || "The server did not accept this feedback.";
          await queueFeedback(farmerId, entry.eventId, { ...entry, error: message });
          failed.push({ entry, message });
        }
      }
    } finally {
      sending = null;
      window.dispatchEvent(new Event("duriai:offline-changed"));
    }
    return { sent, failed };
  })();
  return sending;
}
