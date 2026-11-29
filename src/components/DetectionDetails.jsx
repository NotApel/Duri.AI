import { useContext, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { AuthContext } from "../services/AuthContext";
import {
  fetchFeedbackCategories,
  submitFeedback,
} from "../services/detectionApi";
import DetectionImages from "./DetectionImages";
import { isNetworkFailure } from "../services/feedbackQueue";
import { CONFIDENCE_THRESHOLD } from "../services/detectionData";
const date = (value) =>
  new Date(value).toLocaleString("en-MY", {
    timeZone: "Asia/Kuala_Lumpur",
    dateStyle: "medium",
    timeStyle: "short",
  });
const labels = { DURIAN: "Durian", NOT_DURIAN: "No Durian" };
// The sensor sends 0 when it did not measure a value (0 Hz / 0 s cannot be a
// real fall), so 0 and missing values are both shown as "not measured".
const measured = (value) => value !== null && value !== undefined && value > 0;
export default function DetectionDetails({
  event,
  receipt,
  onSave,
  online,
  available,
  StatusBadge,
  queued,
  onQueue,
  onCancelQueued,
  onSendQueued,
}) {
  const { farmer } = useContext(AuthContext);
  const [label, setLabel] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [comment, setComment] = useState("");
  const [file, setFile] = useState(null);
  const [categories, setCategories] = useState({
    rows: [],
    loading: !receipt,
    error: "",
  });
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (receipt) return;
    const controller = new AbortController();
    async function load() {
      setCategories({ rows: [], loading: true, error: "" });
      try {
        const rows = await fetchFeedbackCategories({
          signal: controller.signal,
        });
        if (!controller.signal.aborted)
          setCategories({ rows, loading: false, error: "" });
      } catch (error) {
        if (!controller.signal.aborted)
          setCategories({ rows: [], loading: false, error: error.message });
      }
    }
    load();
    return () => controller.abort();
  }, [attempt, receipt]);
  async function submit(e) {
    e.preventDefault();
    if (pending.current || receipt) return;
    if (!available) {
      setError(
        "This detection couldn’t be loaded. Open it again with internet before giving feedback.",
      );
      return;
    }
    const category = categories.rows.find((row) => row.id === categoryId);
    if ((label === "NOT_DURIAN" && !category) || (categoryId && !category)) {
      setError("Choose an available feedback category.");
      return;
    }
    if (
      file &&
      (!["image/jpeg", "image/png"].includes(file.type) ||
        file.size > 5 * 1024 * 1024)
    ) {
      setError("Choose a JPEG or PNG image no larger than 5 MB.");
      return;
    }
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      const image = file
        ? await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () =>
              reject(
                new Error(
                  "The feedback image could not be read. Please select it again.",
                ),
              );
            reader.onabort = () =>
              reject(new Error("Reading the feedback image was cancelled."));
            reader.readAsDataURL(file);
          })
        : null;
      const answer = {
        label,
        categoryId: category?.id || null,
        category: category?.name || "No category supplied",
        comment: comment.trim(),
        image,
        eventTime: event.time,
      };
      // No signal: keep the answer on this phone and send it later.
      if (navigator.onLine === false) {
        await onQueue(event.id, answer);
        return;
      }
      let result;
      try {
        result = await submitFeedback(event.id, {
          farmerId: farmer?.farmer_id,
          label,
          categoryId,
          comment,
          image,
        });
      } catch (sendError) {
        if (!isNetworkFailure(sendError)) throw sendError;
        await onQueue(event.id, answer);
        return;
      }
      // Keep the acknowledgement even if the farmer navigated away during POST.
      onSave(event.id, {
        label,
        categoryId: category?.id || null,
        category: category?.name || "No category supplied",
        comment: comment.trim(),
        savedAt: result.feedback_at || new Date().toISOString(),
        feedbackId: String(result.feedback_id),
        eventTime: event.time,
      });
    } catch (error) {
      if (mounted.current) setError(error.message);
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  }
  // Only values the sensor actually measured are shown.
  const vibration = [
    measured(event.amplitude) && [
      "Shake strength",
      `${event.amplitude}${event.amplitudeUnit ? ` ${event.amplitudeUnit}` : ""}`,
    ],
    measured(event.frequency) && ["Frequency", `${event.frequency} Hz`],
    measured(event.duration) && ["Duration", `${event.duration} s`],
  ].filter(Boolean);
  return (
    <>
      <Link className="d-back" to="/map">
        <ArrowLeft size={18} /> Back to orchard map
      </Link>
      <div className="d-detail-grid">
        <article className="d-evidence">
          <div className="d-event-top">
            <span className="d-event-id">Event #{event.id}</span>
            <StatusBadge status={event.status} />
          </div>
          <h2>What happened?</h2>
          {event.simulation && (
            <p className="d-notice">
              Simulated Raspberry Pi event · this record does not verify
              physical sensing or inference.
            </p>
          )}
          <p>Here’s what the sensor and camera recorded.</p>
          <DetectionImages event={event} />
          <dl className="d-facts">
            <div className="d-fact-pair">
              <div>
                <dt>Sensor</dt>
                <dd>{event.node}</dd>
              </div>
              <div>
                <dt>Time (Malaysia)</dt>
                <dd>{date(event.time)}</dd>
              </div>
            </div>
            <div>
              <dt>AI result</dt>
              {event.prediction ? (
                <dd>
                  <span className="d-ai-result">{event.prediction}</span>
                  {event.confidence !== null && (
                    <span className="d-ai-confidence">
                      {" "}
                      · {Math.round(event.confidence)}% sure
                    </span>
                  )}
                  <span className="d-fact-note">
                    {event.confidence === null
                      ? "The AI hasn’t checked this one yet."
                      : event.confidence < CONFIDENCE_THRESHOLD
                        ? "The AI isn’t sure. Please check the photos and tell us below."
                        : "The AI is confident. If it’s wrong, tell us below."}
                  </span>
                </dd>
              ) : (
                <dd>
                  Not checked yet
                  <span className="d-fact-note">
                    The AI hasn’t looked at the photos yet. Check again in a
                    minute.
                  </span>
                </dd>
              )}
            </div>
            <div>
              <dt>Where</dt>
              {event.location ? (
                <dd>
                  Near {event.node}
                  {" · "}
                  <a
                    className="d-map-link"
                    href={`https://www.google.com/maps?q=${event.location.join(",")}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open in Google Maps
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </a>
                  <span className="d-fact-note">
                    {event.location.join(", ")} · This is the sensor’s position
                    {event.locationRecordedAt
                      ? ` (updated ${date(event.locationRecordedAt)})`
                      : ""}
                    . The fruit should be nearby.
                  </span>
                </dd>
              ) : (
                <dd>
                  Location not available
                  <span className="d-fact-note">
                    This sensor hasn’t sent its position yet.
                  </span>
                </dd>
              )}
            </div>
          </dl>
          {vibration.length > 0 && (
            <>
              <h3>Vibration</h3>
              <div className="d-measurements">
                {vibration.map(([label, value]) => (
                  <div key={label}>
                    <strong>{value}</strong>
                    <span>{label}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </article>
        <aside className="d-feedback">
          <h2>Your feedback</h2>
          <p>
            Record your own assessment. The model prediction remains separate.
          </p>
          {!receipt && queued ? (
            <div
              className={queued.error ? "d-error" : "d-success"}
              role="status"
            >
              <strong>
                {queued.error
                  ? "This feedback couldn’t be sent."
                  : "Saved on this phone · waiting to send"}
              </strong>
              <p>
                Your answer: {labels[queued.label]} · {queued.category}
              </p>
              {queued.comment && <p>{queued.comment}</p>}
              <p>
                {queued.error
                  ? queued.error
                  : `Saved ${date(queued.queuedAt)}. It will be sent automatically when you’re back online.`}
              </p>
              <div className="ui-actions">
                {online && !queued.error && (
                  <button
                    type="button"
                    className="ui-button"
                    onClick={onSendQueued}
                  >
                    Send now
                  </button>
                )}
                <button
                  type="button"
                  className="ui-button"
                  onClick={() => onCancelQueued(event.id)}
                >
                  {queued.error ? "Remove and answer again" : "Undo"}
                </button>
              </div>
            </div>
          ) : receipt ? (
            <div className="d-success" role="status">
              <strong>Feedback accepted by the server.</strong>
              <p>
                Your assessment: {labels[receipt.label]} · {receipt.category}
              </p>
              <p>{receipt.comment}</p>
              <p>
                {date(receipt.savedAt)} · submission #{receipt.feedbackId}
              </p>
            </div>
          ) : (
            <>
              {categories.loading && (
                <p role="status">Loading feedback categories…</p>
              )}
              {categories.error && (
                <div className="d-error" role="alert">
                  {categories.error}{" "}
                  <button
                    className="ui-button"
                    onClick={() => setAttempt((n) => n + 1)}
                  >
                    Retry categories
                  </button>
                </div>
              )}
              {!categories.loading &&
                !categories.error &&
                !categories.rows.length && (
                  <p className="d-notice">
                    No categories are configured. Durian can be submitted
                    without a category; No Durian needs an available category.
                  </p>
                )}
              <form onSubmit={submit}>
                <fieldset disabled={saving || !available}>
                  <legend>How would you classify this event?</legend>
                  {Object.entries(labels).map(([value, text]) => (
                    <label
                      className={`d-choice ${label === value ? "d-selected" : ""}`}
                      key={value}
                    >
                      <input
                        type="radio"
                        name="feedback"
                        required
                        value={value}
                        checked={label === value}
                        onChange={() => setLabel(value)}
                      />
                      {text}
                    </label>
                  ))}
                  <label className="d-field" htmlFor="feedback-category">
                    Feedback category
                    {label === "NOT_DURIAN"
                      ? " (required for No Durian)"
                      : " (optional)"}
                    <select
                      id="feedback-category"
                      disabled={categories.loading || Boolean(categories.error)}
                      required={label === "NOT_DURIAN"}
                      value={categoryId}
                      onChange={(e) => setCategoryId(e.target.value)}
                    >
                      <option value="">
                        {label === "NOT_DURIAN"
                          ? "Choose a category"
                          : "No category"}
                      </option>
                      {categories.rows.map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="d-field" htmlFor="feedback-comment">
                    Detailed comments (optional)
                    <textarea
                      id="feedback-comment"
                      maxLength={500}
                      rows={3}
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                      placeholder="What did you observe?"
                    />
                  </label>
                  <label className="d-field" htmlFor="feedback-image">
                    Upload feedback image (optional)
                    <input
                      id="feedback-image"
                      type="file"
                      accept="image/jpeg,image/png"
                      onChange={(e) => setFile(e.target.files[0] || null)}
                    />
                  </label>
                  <button
                    className="d-primary"
                    type="submit"
                    disabled={
                      label === "NOT_DURIAN" &&
                      (categories.loading ||
                        Boolean(categories.error) ||
                        !categories.rows.length)
                    }
                  >
                    {saving ? "Submitting…" : "Submit feedback"}
                  </button>
                </fieldset>
                {!saving && (
                  <Link className="d-back" to="/map">
                    Cancel
                  </Link>
                )}
              </form>
              {error && (
                <p className="d-error" role="alert">
                  {error}
                </p>
              )}
            </>
          )}
          <Link className="d-back" to="/analytics">
            View Harvest Logs <ArrowUpRight size={18} />
          </Link>
        </aside>
      </div>
    </>
  );
}
