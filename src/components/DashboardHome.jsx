import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest, fetchTraining } from "../services/api";
import { detectionType } from "../services/detectionData";
import LiveHarvestChart from "./LiveHarvestChart";
import { countNodeStates } from "../services/nodeStatus";
import { normalizeTraining } from "../services/trainingData";
import { farmDate } from "../services/farmData";
import NodeStatus from "./NodeStatus";

export default function DashboardHome() {
  const [search, setSearch] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const read = (path) =>
          apiRequest(`/${path}`, { signal: controller.signal });

        // Optional training statistics must not delay core orchard data.
        // Same conversion as the Training page (currentAccuracy "97.30%" →
        // accuracy 97.3), plus the last training time.
        const training = fetchTraining({ signal: controller.signal })
          .then((raw) => ({
            ...normalizeTraining(raw),
            lastRetrained:
              raw.lastRetrained && Number.isFinite(Date.parse(raw.lastRetrained))
                ? raw.lastRetrained
                : null,
          }))
          .catch(() => null);
        // Optional daily trend for the chart must not delay core orchard data.
        const daily = read("analytics/daily").catch(() => null);
        const [detections, stats, nodes] = await Promise.all([
          read("detections"),
          read("analytics/stats"),
          read("nodes"),
        ]);

        if (
          !Array.isArray(detections) ||
          !Array.isArray(nodes) ||
          typeof stats.total !== "number"
        )
          throw new Error("Unexpected response");

        if (controller.signal.aborted) return;
        setData({ detections, stats, nodes, trainingStats: null, daily: null });
        training.then((trainingStats) => {
          if (!controller.signal.aborted)
            setData((current) =>
              current ? { ...current, trainingStats } : current,
            );
        });
        daily.then((dailyCounts) => {
          if (!controller.signal.aborted)
            setData((current) =>
              current ? { ...current, daily: dailyCounts } : current,
            );
        });
      } catch (err) {
        if (err.name !== "AbortError")
          setError(
            "Orchard data is unavailable. Check that the backend and database are running, then try again.",
          );
      }
    }
    load();
    return () => controller.abort();
  }, [attempt]);
  const nodes =
    data?.nodes.filter((node) =>
      `${node.node_name}`.toLowerCase().includes(search.toLowerCase()),
    ) || [];
  const sensorCounts = countNodeStates(data?.nodes || []);
  const recentCountFor = (nodeName) =>
    data.detections.filter((event) => event.node_name === nodeName).length;
  return (
    <div className="ui-page dashboard-grid">
      <header className="ui-page-header">
        <h1>Dashboard</h1>
        <Link className="ui-button" to="/map">
          Open Orchard Map
        </Link>
      </header>
      {error ? (
        <section className="ui-panel">
          <h2>Unable to load orchard data</h2>
          <p className="ui-notice ui-error mb-4" role="alert">
            {error}
          </p>
          <button
            className="ui-button"
            onClick={() => {
              setError("");
              setData(null);
              setAttempt((value) => value + 1);
            }}
          >
            Try again
          </button>
        </section>
      ) : !data ? (
        <p className="ui-notice" role="status">
          Loading orchard data…
        </p>
      ) : (
        <>
          {/* 1. Summary stats */}
          <dl className="ui-summary">
            <div>
              <dt>Total events</dt>
              <dd>{data.stats.total}</dd>
            </div>
            <div>
              <dt>Verified events</dt>
              <dd>{data.stats.verified ?? "Unavailable"}</dd>
            </div>
            <div>
              <dt>Sensors working</dt>
              <dd>
                {sensorCounts.ACTIVE} / {data.nodes.length}
              </dd>
              <p className="node-count-detail">
                {sensorCounts.QUIET > 0 && `${sensorCounts.QUIET} to check · `}
                {sensorCounts.SETUP > 0 &&
                  `${sensorCounts.SETUP} waiting for setup · `}
                Working = sent data in the last 24 hours
              </p>
            </div>
            <div>
              <dt>Feedback records</dt>
              <dd>{data.trainingStats?.totalCorrections ?? "Unavailable"}</dd>
            </div>
            <div>
              <dt>AI accuracy · last retrain</dt>
              <dd style={{ color: "var(--ui-green)", fontWeight: "bold" }}>
                {data.trainingStats?.accuracy == null
                  ? "Not retrained yet"
                  : `${data.trainingStats.accuracy}%`}
              </dd>
              {data.trainingStats?.lastRetrained && (
                <p className="node-count-detail">
                  Trained {farmDate(data.trainingStats.lastRetrained)}
                </p>
              )}
            </div>
          </dl>
          <p className="ui-muted">
            AI accuracy is how often the model was right on a held-back set of
            your labelled photos, measured right after its most recent
            retraining run. It is not checked against new field events.
          </p>

          {/* 2. Chart, centered between the summary and the tables */}
          <div className="dashboard-chart">
            <LiveHarvestChart data={data.daily} />
          </div>

          {/* 3. Sensor nodes: name and recent activity only */}
          <div className="ui-page-header">
            <h2>Sensor nodes · your plots</h2>
            <label className="ui-field" htmlFor="node-search">
              Search nodes
              <input
                id="node-search"
                type="search"
                className="ui-input"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Node name"
              />
            </label>
          </div>
          <div className="ui-table-wrap">
            <table className="ui-table">
              <thead>
                <tr>
                  <th scope="col">Node</th>
                  <th scope="col">Status</th>
                  <th scope="col">Recent events</th>
                </tr>
              </thead>
              <tbody>
                {nodes.map((node) => (
                  <tr key={node.node_id}>
                    <td>{node.node_name}</td>
                    <td>
                      <NodeStatus node={node} />
                    </td>
                    <td>{recentCountFor(node.node_name)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!nodes.length && (
              <p className="p-6 ui-muted">
                {data.nodes.length
                  ? "No nodes match your search."
                  : "No sensor nodes are registered for this plot."}
              </p>
            )}
          </div>
          <p className="ui-muted">
            Recent events refer to the latest 20 records returned by the API.
          </p>

          {/* 4. Recent detections */}
          <section className="ui-panel dashboard-recent">
            <h2>Recent Detections</h2>
            <div className="ui-table-wrap">
              <table className="ui-table">
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">Node</th>
                    <th scope="col">Detection Type</th>
                    <th scope="col">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {data.detections.slice(0, 5).map((event) => (
                    <tr key={event.detection_id}>
                      <td>
                        {new Date(event.detection_at).toLocaleString("en-MY", {
                          timeZone: "Asia/Kuala_Lumpur",
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </td>
                      <td>{event.node_name}</td>
                      <td>{detectionType(event)}</td>
                      <td>
                        <Link
                          className="ui-text-link"
                          to={`/map/events/${encodeURIComponent(event.detection_id)}`}
                        >
                          View details
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!data.detections.length && (
                <p className="p-6 ui-muted">
                  No detections are available yet.
                </p>
              )}
            </div>
          </section>
        </>
      )}
      <Link className="ui-text-link" to="/analytics">
        View Harvest Logs
      </Link>
    </div>
  );
}