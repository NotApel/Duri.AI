import { useContext, useState } from "react";
import { WifiOff, Wifi } from "lucide-react";
import { AuthContext } from "../services/AuthContext";
import { useDetections } from "../services/DetectionContext";
import { useOfflineStatus } from "../services/useOfflineStatus";
import { clearOfflineData } from "../services/offlineStore";
import { farmDate } from "../services/farmData";

// Real offline mode status (replaces the old demo "Offline cache" checkbox).
export default function OfflineSettings() {
  const { farmer } = useContext(AuthContext);
  const { syncQueued } = useDetections();
  const status = useOfflineStatus(farmer?.farmer_id);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const summary = status.summary;

  async function sendNow() {
    setBusy("send");
    setMessage("");
    await syncQueued();
    setBusy("");
    setMessage("Done. Anything that couldn’t be sent stays waiting here.");
  }
  async function clearSaved() {
    if (
      !window.confirm(
        "Delete the detections, photos and other data saved on this phone?\n\nFeedback that is still waiting to send will be deleted too. Your data on the server is not affected.",
      )
    )
      return;
    setBusy("clear");
    await clearOfflineData();
    setBusy("");
    setMessage("Saved data deleted from this phone.");
  }

  return (
    <section className="ui-panel offline-settings" aria-labelledby="offline-heading">
      <h2 id="offline-heading">
        {status.online ? (
          <Wifi size={20} aria-hidden="true" />
        ) : (
          <WifiOff size={20} aria-hidden="true" />
        )}
        Offline mode
      </h2>
      <p className="ui-setting-description">
        Duri.AI saves what you open on this phone. With no signal in the orchard
        you can still see recent detections and their photos, your sensors and
        notifications, and give feedback. Feedback is sent automatically when
        you’re back online.
      </p>
      <dl className="farm-facts">
        <div>
          <dt>Connection</dt>
          <dd>{status.online ? "Online" : "Offline"}</dd>
        </div>
        <div>
          <dt>Last saved</dt>
          <dd>
            {summary?.lastSaved ? farmDate(summary.lastSaved) : "Nothing saved yet"}
          </dd>
        </div>
        <div>
          <dt>Photos saved</dt>
          <dd>{summary ? summary.photos : "—"}</dd>
        </div>
        <div>
          <dt>Feedback waiting to send</dt>
          <dd>{summary ? summary.queued : "—"}</dd>
        </div>
      </dl>
      <p className="ui-muted">
        Not available offline: the map background, AI training, and changes to
        plots, sensors or notifications. Saved data is removed when you log out.
      </p>
      <div className="ui-actions">
        {summary?.queued > 0 && (
          <button
            className="ui-button primary"
            disabled={!status.online || Boolean(busy)}
            onClick={sendNow}
          >
            {busy === "send" ? "Sending…" : "Send waiting feedback now"}
          </button>
        )}
        <button
          className="ui-button"
          disabled={Boolean(busy)}
          onClick={clearSaved}
        >
          {busy === "clear" ? "Deleting…" : "Delete data saved on this phone"}
        </button>
      </div>
      {message && (
        <p className="ui-notice" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
