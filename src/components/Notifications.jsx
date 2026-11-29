import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useFarm } from "../services/FarmContext";
import { useFarmList } from "../services/useFarmList";
import { markBackendRead, deleteBackendRecord } from "../services/farmApi";
import { farmDate } from "../services/farmData";
import { FarmListState } from "./FarmControls";
import RealtimeNotification from "../RealtimeNotification";
export default function Notifications() {
  const { mode, state, dispatch, farmerId, online } = useFarm();
  const backend = useFarmList("notifications", farmerId, mode === "backend");
  const [acknowledged, setAcknowledged] = useState({});
  const rows =
    mode === "simulation"
      ? state.notifications
      : backend.rows.map((row) => ({
          ...row,
          is_read:
            row.is_read ||
            acknowledged[row.notification_id]?.created_at === row.created_at,
        }));
  const [filter, setFilter] = useState("all");
  const [selectedId, setSelectedId] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(""); // id being deleted
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const heading = useRef(null);
  const selected = rows.find((row) => row.notification_id === selectedId);
  const visible = rows.filter(
    (row) =>
      filter === "all" || (filter === "read" ? row.is_read : !row.is_read),
  );
  async function markRead() {
    if (!selected || selected.is_read || pending.current) return;
    setError("");
    if (mode === "simulation") {
      if (dispatch({ type: "markRead", id: selected.notification_id }))
        setMessage("Marked as read.");
      return;
    }
    if (!online || backend.loading || backend.error) return;
    pending.current = true;
    setSaving(true);
    try {
      const receipt = await markBackendRead(selected.notification_id, farmerId);
      setAcknowledged((previous) => ({
        ...previous,
        [receipt.notification_id]: receipt,
      }));
      setMessage("Marked as read.");
      backend.refresh();
    } catch (error) {
      setError(error.message);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  const canChange =
    mode === "simulation" || (online && !backend.loading && !backend.error);
  async function removeNotification(row = selected) {
    if (!row || pending.current) return;
    if (
      !window.confirm(
        `Delete this notification?\n\n“${row.title}” · ${farmDate(row.created_at)}\n\nThe detection itself is kept.`,
      )
    )
      return;
    setError("");
    setMessage("");
    if (mode === "simulation") {
      if (dispatch({ type: "deleteNotification", id: row.notification_id })) {
        if (selectedId === row.notification_id) setSelectedId("");
        setMessage("Notification deleted.");
      }
      return;
    }
    if (!canChange) return;
    pending.current = true;
    setDeleting(row.notification_id);
    try {
      await deleteBackendRecord("notifications", row.notification_id);
      if (selectedId === row.notification_id) setSelectedId("");
      setMessage("Notification deleted.");
      backend.refresh();
    } catch (error) {
      setError(error.message);
    } finally {
      pending.current = false;
      setDeleting("");
    }
  }
  return (
    <>
    <RealtimeNotification />
      <div className="farm-toolbar">
        <label className="ui-field" htmlFor="notification-filter">
          Show notifications
          <select
            id="notification-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">All notifications</option>
            <option value="unread">Unread only</option>
            <option value="read">Read only</option>
          </select>
        </label>
        {mode === "backend" && (
          <button
            className="ui-button"
            disabled={backend.loading}
            onClick={backend.refresh}
          >
            Refresh notifications
          </button>
        )}
      </div>
      <p className="ui-muted">
        {rows.filter((row) => !row.is_read).length} unread
        {mode === "simulation" ? " (practice mode)" : ""}. Phone alerts are not
        turned on yet, so check this page for new detections.
      </p>
      {mode === "backend" && (
        <FarmListState resource={backend} noun="notifications" />
      )}
      {mode === "backend" && !online && (
        <p className="ui-notice" role="status">
          You’re offline. These notifications may be out of date. Connect to
          the internet to mark them read or delete them.
        </p>
      )}
      {message && (
        <p className="ui-notice" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="ui-notice ui-error" role="alert">
          {error}
        </p>
      )}
      <div className="farm-grid">
        <section className="ui-panel">
          <h2>Notifications</h2>
          <ul className="farm-record-list">
            {visible.map((row) => (
              <li key={row.notification_id} className="farm-noti-row">
                <div>
                  <button
                    className="ui-text-link"
                    aria-pressed={selectedId === row.notification_id}
                    onClick={() => {
                      setSelectedId(row.notification_id);
                      setError("");
                      setMessage("");
                      requestAnimationFrame(() => heading.current?.focus());
                    }}
                  >
                    {row.title}
                  </button>
                  <p>
                    {row.is_read ? "Read" : "Unread"} · {farmDate(row.created_at)}
                  </p>
                </div>
                <button
                  className="ui-button"
                  aria-label={`Delete notification: ${row.title}, ${farmDate(row.created_at)}`}
                  disabled={Boolean(deleting) || !canChange}
                  onClick={() => removeNotification(row)}
                >
                  {deleting === row.notification_id ? "Deleting…" : "Delete"}
                </button>
              </li>
            ))}
          </ul>
          {!visible.length &&
            (mode === "simulation" || (backend.loaded && !backend.error)) && (
              <p role="status">
                {filter === "unread"
                  ? "No unread notifications. You’re all caught up."
                  : filter === "read"
                    ? "No read notifications yet."
                    : "No notifications yet. New detections will show up here."}
              </p>
            )}
          {mode === "simulation" && !rows.length && (
            <p>
              <Link className="ui-text-link" to="/nodes">
                Register a node and simulate a candidate event
              </Link>
            </p>
          )}
        </section>
        {selected ? (
          <section className="ui-panel">
            <h2 ref={heading} tabIndex={-1}>
              {selected.title}
            </h2>
            <p>{selected.message_noti}</p>
            <dl className="farm-facts">
              <div>
                <dt>Time · MYT</dt>
                <dd>{farmDate(selected.created_at)}</dd>
              </div>
              <div>
                <dt>Read state</dt>
                <dd>{selected.is_read ? "Read" : "Unread"}</dd>
              </div>
            </dl>
            {selected.detection_id ? (
              <p>
                <Link
                  className="ui-text-link"
                  to={
                    mode === "simulation"
                      ? `/map/simulation/events/${encodeURIComponent(selected.detection_id)}`
                      : `/map/events/${encodeURIComponent(selected.detection_id)}`
                  }
                >
                  View detection details
                </Link>
              </p>
            ) : (
              <p>This notification isn’t linked to a detection.</p>
            )}
            <div className="ui-actions">
              <button
                className="ui-button primary"
                disabled={
                  saving ||
                  selected.is_read ||
                  (mode === "backend" &&
                    (!online || backend.loading || Boolean(backend.error)))
                }
                onClick={markRead}
              >
                {saving
                  ? "Saving…"
                  : selected.is_read
                    ? "Already read"
                    : "Mark as read"}
              </button>
              <button
                className="ui-button"
                disabled={Boolean(deleting) || !canChange}
                onClick={() => removeNotification(selected)}
              >
                {deleting === selected.notification_id ? "Deleting…" : "Delete"}
              </button>
              <button className="ui-button" onClick={() => setSelectedId("")}>
                Close
              </button>
            </div>
          </section>
        ) : (
          <p className="farm-empty">
            Tap a notification to see the details.
          </p>
        )}
      </div>
    </>
  );
}