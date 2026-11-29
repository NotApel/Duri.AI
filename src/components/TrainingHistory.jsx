import { useCallback, useEffect, useRef, useState } from "react";
import { TrendingUp, RefreshCw } from "lucide-react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { fetchTraining, retrain } from "../services/api";
import { normalizeTraining } from "../services/trainingData";
import { farmDate } from "../services/farmData";

// Backend status values come from the ai_status table: idle, requested,
// training, completed, failed.
const ACTIVE_STATUSES = ["requested", "training"];

// Next automatic run: Sunday 2:00 am Malaysia time = Saturday 18:00 UTC.
// Keep in sync with the cron in .github/workflows/retrain-ai.yml.
function nextScheduledRun(now = new Date()) {
  const next = new Date(now);
  next.setUTCHours(18, 0, 0, 0);
  next.setUTCDate(next.getUTCDate() + ((6 - next.getUTCDay() + 7) % 7));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 7);
  return next;
}

const shortDate = (value) =>
  new Date(value).toLocaleDateString("en-MY", {
    timeZone: "Asia/Kuala_Lumpur",
    day: "numeric",
    month: "short",
  });

export default function TrainingHistory() {
  const [result, setResult] = useState({
    stats: null,
    worker: null,
    lastRetrained: null,
    schedule: null,
    available: false,
    loading: true,
    error: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");
  const pending = useRef(false);
  const active = useRef(null);
  const loadStats = useCallback(async () => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    try {
      const data = await fetchTraining({ signal: controller.signal });
      const stats = normalizeTraining(data);
      if (!controller.signal.aborted)
        setResult({
          stats,
          worker: data.worker || null,
          lastRetrained:
            data.lastRetrained && Number.isFinite(Date.parse(data.lastRetrained))
              ? data.lastRetrained
              : null,
          schedule: data.weekly_schedule || null,
          available: data.retraining_available === true,
          loading: false,
          error: "",
        });
    } catch (error) {
      if (!controller.signal.aborted)
        setResult((previous) => ({
          ...previous,
          loading: false,
          error: error.message,
        }));
    }
  }, []);
  useEffect(() => {
    const timer = setTimeout(loadStats, 0);
    return () => {
      clearTimeout(timer);
      active.current?.abort();
    };
  }, [loadStats]);
  const processing = ACTIVE_STATUSES.includes(result.worker?.status);
  useEffect(() => {
    if (!processing) return;
    const timer = setInterval(loadStats, 5000);
    return () => clearInterval(timer);
  }, [processing, loadStats]);
  async function handleRetrain() {
    if (pending.current) return;
    pending.current = true;
    setSubmitting(true);
    setMessage("");
    try {
      const response = await retrain();
      setMessage(response.message || "Training started.");
      await loadStats();
    } catch (error) {
      setResult((previous) => ({ ...previous, error: error.message }));
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }

  if (result.loading)
    return (
      <p className="ui-notice" role="status">
        Loading training history…
      </p>
    );

  const { stats, worker, error } = result;
  const schedule = result.schedule || "every Sunday at 2:00 am";
  const progress = Number.isFinite(worker?.progress)
    ? Math.min(100, Math.max(0, worker.progress))
    : null;
  const waitingCount = stats?.pendingTraining;
  const history = (stats?.evaluations || []).map((item) => ({
    ...item,
    label: shortDate(item.evaluated_at),
  }));

  return (
    <div className="ui-page training-page">
      <header className="ui-page-header">
        <div>
          <h1>AI Training History</h1>
          <p className="ui-muted mt-2">
            See how your feedback makes the Duri.AI model smarter over time.
          </p>
        </div>
        <div className="training-action">
          <button
            className="ui-button primary"
            onClick={handleRetrain}
            disabled={submitting || processing || !result.available}
          >
            <RefreshCw
              size={18}
              aria-hidden="true"
              className={processing ? "training-spin" : undefined}
            />
            {submitting
              ? "Starting…"
              : processing
                ? "Training in progress…"
                : "Retrain Now"}
          </button>
          <p className="ui-muted">
            The AI retrains automatically <strong>{schedule}</strong>{" "}
            (Malaysia time). Tap to update it now.
          </p>
        </div>
      </header>

      {error && (
        <p className="ui-notice ui-error" role="alert">
          {error}{" "}
          <button className="ui-button" onClick={loadStats}>
            Try again
          </button>
        </p>
      )}
      {message && !processing && (
        <p className="ui-notice" role="status">
          {message}
        </p>
      )}

      {processing && (
        <section className="ui-panel training-live" aria-live="polite">
          <h2>
            <RefreshCw size={20} aria-hidden="true" className="training-spin" />
            Training in progress
          </h2>
          <p>{worker?.message || "Getting ready to train…"}</p>
          {progress !== null && (
            <div
              className="training-bar"
              role="progressbar"
              aria-label="Training progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
            >
              <span style={{ width: `${progress}%` }} />
            </div>
          )}
          <dl className="farm-facts">
            {worker?.started_at && (
              <div>
                <dt>Started</dt>
                <dd>{farmDate(worker.started_at)}</dd>
              </div>
            )}
            <div>
              <dt>Last update</dt>
              <dd>{farmDate(worker?.updated_at)}</dd>
            </div>
          </dl>
          <p className="ui-muted">
            This usually takes 5–15 minutes. You can leave this page; training
            keeps going.
          </p>
        </section>
      )}

      <dl className="ui-summary">
        <div>
          <dt>Feedback given</dt>
          <dd>{stats?.totalCorrections ?? "—"}</dd>
        </div>
        <div>
          <dt>Waiting for next training</dt>
          <dd>{waitingCount ?? "—"}</dd>
        </div>
        <div>
          <dt>Current AI accuracy</dt>
          <dd>
            {stats?.accuracy !== null && stats?.accuracy !== undefined
              ? `${stats.accuracy}%`
              : "Not trained yet"}
          </dd>
        </div>
        <div>
          <dt>Last trained</dt>
          <dd className="training-date">
            {result.lastRetrained
              ? farmDate(result.lastRetrained)
              : "Not trained yet"}
          </dd>
        </div>
      </dl>

      <section className="ui-panel">
        <h2>
          <TrendingUp size={20} aria-hidden="true" /> AI accuracy over time
        </h2>
        <p className="ui-muted mt-2">
          Each point is one training run, tested on photos the AI did not learn
          from.
        </p>
        {history.length ? (
          <div className="training-chart">
            <ResponsiveContainer>
              <LineChart
                data={history}
                margin={{ top: 12, right: 16, bottom: 0, left: -12 }}
              >
                <CartesianGrid stroke="#b6b265" strokeDasharray="3 3" />
                <XAxis dataKey="label" stroke="#37583a" fontSize={12} />
                <YAxis
                  domain={[0, 100]}
                  stroke="#37583a"
                  fontSize={12}
                  unit="%"
                />
                <Tooltip
                  formatter={(value) => [`${value}%`, "Accuracy"]}
                  labelFormatter={(_, items) =>
                    items?.[0]
                      ? `Trained ${farmDate(items[0].payload.evaluated_at)} · tested on ${items[0].payload.sample_count} photos`
                      : ""
                  }
                />
                <Line
                  dataKey="accuracy"
                  name="Accuracy"
                  stroke="#37583a"
                  strokeWidth={2}
                  dot={{ r: 5, fill: "#ffdc83", stroke: "#37583a" }}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="ui-notice mt-4">
            No training runs yet. After the first training, its accuracy will
            show here, and each new run adds a point.
          </p>
        )}
      </section>

      <section className="ui-panel">
        <h2>
          <RefreshCw size={20} aria-hidden="true" /> Model status
        </h2>
        <dl className="farm-facts mt-2">
          <div>
            <dt>Last trained</dt>
            <dd>
              {result.lastRetrained
                ? farmDate(result.lastRetrained)
                : "Not trained yet"}
            </dd>
          </div>
          <div>
            <dt>Next automatic training</dt>
            <dd>{farmDate(nextScheduledRun())}</dd>
          </div>
          <div>
            <dt>Feedback</dt>
            <dd>
              {waitingCount
                ? `${waitingCount} feedback waiting for the next training.`
                : "All feedback has been used for training."}
            </dd>
          </div>
        </dl>
        {worker?.status === "failed" && (
          <p className="ui-notice ui-error mt-4" role="alert">
            Last training didn’t finish:{" "}
            {worker.message || "please try again later."}
            {worker.updated_at ? ` (${farmDate(worker.updated_at)})` : ""}
          </p>
        )}
        {worker?.status === "completed" && worker.message && (
          <p className="ui-muted mt-4">{worker.message}</p>
        )}
      </section>
    </div>
  );
}
