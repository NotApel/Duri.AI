import { useRef, useState } from "react";
import { useFarm } from "../services/FarmContext";
import { useFarmList } from "../services/useFarmList";
import { saveBackendNode, deleteBackendRecord } from "../services/farmApi";
import { FarmPlotPicker, FarmListState } from "./FarmControls";
import NodeLocationPicker from "./NodeLocationPicker";
import NodeStatus from "./NodeStatus";
import { nodeLocation } from "../services/nodeLocation";
import { farmDate } from "../services/farmData";
export default function NodeManagement() {
  const {
    mode,
    state,
    plots,
    selectedPlotId,
    selectPlot,
    dispatch,
    backendPlots,
    online,
  } = useFarm();
  const backend = useFarmList("nodes", selectedPlotId, mode === "backend");
  const nodes =
    mode === "simulation"
      ? state.nodes.filter((n) => n.plot_id === selectedPlotId)
      : backend.rows;
  const [draft, setDraft] = useState(null);
  const [selectedId, setSelectedId] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const heading = useRef(null);
  const selected = nodes.find((n) => n.node_id === selectedId);
  const unavailable =
    mode === "backend" &&
    (!online ||
      backend.loading ||
      backendPlots.loading ||
      Boolean(backend.error || backendPlots.error));
  function edit(node) {
    setDraft(
      node
        ? { ...node, pin: nodeLocation(node.latitude, node.longitude) }
        : { node_name: "", plot_id: selectedPlotId, pin: null },
    );
    setError("");
    setMessage("");
    requestAnimationFrame(() => heading.current?.focus());
  }
  async function save(e) {
    e.preventDefault();
    if (pending.current || unavailable) return;
    setError("");
    if (!plots.some((p) => p.plot_id === draft.plot_id)) {
      setError("Select an available farm plot.");
      return;
    }
    if (mode === "simulation") {
      const id = draft.node_id || `SIM-NODE-${crypto.randomUUID()}`;
      if (dispatch({ type: "saveNode", id, draft })) {
        selectPlot(draft.plot_id);
        setSelectedId(id);
        setDraft(null);
        setMessage(
          "Node saved (practice mode).",
        );
      }
      return;
    }
    pending.current = true;
    setSaving(true);
    try {
      const result = await saveBackendNode(draft);
      selectPlot(result.plot_id);
      setSelectedId(result.node_id);
      setDraft(null);
      setMessage(
        "Node saved.",
      );
      backend.refresh();
    } catch (error) {
      setError(error.message);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  async function changeNode(remove = false) {
    if (pending.current || unavailable) return;
    if (
      remove &&
      !window.confirm(
        `Delete node “${selected.node_name}”? Nodes with sensor history cannot be deleted.`,
      )
    )
      return;
    setError("");
    setMessage("");
    if (mode === "simulation") {
      const action = remove
        ? { type: "deleteNode", id: selected.node_id }
        : {
            type: "active",
            id: selected.node_id,
            is_active: selected.is_active === false,
          };
      if (dispatch(action)) {
        if (remove) setSelectedId("");
        setMessage(
          remove
            ? "Simulated node deleted."
            : "Simulated node availability updated.",
        );
      }
      return;
    }
    pending.current = true;
    setSaving(true);
    try {
      if (remove) await deleteBackendRecord("nodes", selected.node_id);
      else
        await saveBackendNode({
          ...selected,
          is_active: selected.is_active === false,
        });
      if (remove) setSelectedId("");
      backend.refresh();
      setMessage(
        remove ? "Node deleted by the backend." : "Node availability updated.",
      );
    } catch (error) {
      setError(error.message);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  function simulate(type) {
    const saved = dispatch({
      type,
      id: selected.node_id,
      now: new Date().toISOString(),
      eventId: `SIM-EVENT-${crypto.randomUUID()}`,
      notificationId: `SIM-NOTICE-${crypto.randomUUID()}`,
    });
    if (saved)
      setMessage(
        "Simulated candidate and unread notification created. No harvest has been confirmed.",
      );
  }
  return (
    <>
      {mode === "backend" && (
        <FarmListState resource={backendPlots} noun="farm plots" />
      )}
      <div className="farm-toolbar">
        <FarmPlotPicker
          onChange={() => {
            setSelectedId("");
            setDraft(null);
            setMessage("");
            setError("");
          }}
        />
        <button
          className="ui-button primary"
          disabled={!selectedPlotId || saving || unavailable}
          onClick={() => edit()}
        >
          Register node
        </button>
        {mode === "backend" && (
          <button
            className="ui-button"
            disabled={!selectedPlotId || backend.loading}
            onClick={backend.refresh}
          >
            Refresh nodes
          </button>
        )}
      </div>
      {!selectedPlotId && (
        <p className="ui-notice">
          Select a farm plot to manage its nodes. Create a plot first if none
          are available.
        </p>
      )}
      {mode === "backend" && selectedPlotId && (
        <FarmListState resource={backend} noun="sensor nodes" />
      )}
      {mode === "backend" && !online && (
        <p role="status" className="ui-notice">
          You’re offline. Backend node changes require a connection.
        </p>
      )}
      {error && (
        <p className="ui-notice ui-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="ui-notice" role="status">
          {message}
        </p>
      )}
      {selectedPlotId && (
        <div className="ui-table-wrap">
          <table className="ui-table">
            <caption className="sr-only">
              {mode === "simulation" ? "Simulated" : "Backend"} sensor nodes for
              the selected plot
            </caption>
            <thead>
              <tr>
                {["Node", "Status", "Location"].map((text) => (
                  <th scope="col" key={text}>
                    {text}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {nodes.map((node) => (
                <tr key={node.node_id}>
                  <td>
                    <button
                      className="ui-text-link"
                      aria-pressed={selectedId === node.node_id}
                      onClick={() => {
                        setSelectedId(node.node_id);
                        setDraft(null);
                        setError("");
                        setMessage("");
                      }}
                    >
                      {node.node_name}
                    </button>
                  </td>
                  <td>
                    <NodeStatus node={node} />
                  </td>
                  <td>
                    {nodeLocation(node.latitude, node.longitude)
                      ? "Pinned"
                      : "Not set"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!nodes.length &&
            (mode === "simulation" || (backend.loaded && !backend.error)) && (
              <p className="farm-empty" role="status">
                No nodes registered for this plot.
              </p>
            )}
        </div>
      )}
      {draft ? (
        <form className="ui-panel ui-form farm-editor" onSubmit={save}>
          <h2 ref={heading} tabIndex={-1}>
            {draft.node_id ? "Edit node" : "Register node"}
          </h2>
          <fieldset disabled={saving}>
            <legend className="sr-only">Node configuration</legend>
            <label className="ui-field" htmlFor="node-plot">
              Assigned farm plot
              <select
                id="node-plot"
                required
                value={draft.plot_id}
                onChange={(e) =>
                  setDraft({ ...draft, plot_id: e.target.value })
                }
              >
                <option value="">Select a plot</option>
                {plots.map((p) => (
                  <option key={p.plot_id} value={p.plot_id}>
                    {p.farm_name} · {p.plot_name}
                  </option>
                ))}
              </select>
            </label>
            <label className="ui-field" htmlFor="node-name">
              Node name
              <input
                id="node-name"
                required
                maxLength={50}
                value={draft.node_name}
                onChange={(e) =>
                  setDraft({ ...draft, node_name: e.target.value })
                }
              />
            </label>
            <NodeLocationPicker
              value={draft.pin}
              fallback={
                nodes
                  .filter((n) => n.node_id !== draft.node_id)
                  .map((n) => nodeLocation(n.latitude, n.longitude))
                  .find(Boolean) ||
                (() => {
                  const plot = plots.find((p) => p.plot_id === draft.plot_id);
                  return plot ? nodeLocation(plot.latitude, plot.longitude) : null;
                })()
              }
              onChange={(pin) =>
                setDraft({ ...draft, pin, location_changed: true })
              }
            />
            <p className="ui-muted">
              A node that already has sensor history can’t be moved to another
              plot.
            </p>
            <div className="ui-actions">
              <button
                className="ui-button primary"
                type="submit"
                disabled={unavailable}
              >
                {saving ? "Saving…" : "Save node"}
              </button>
              <button
                type="button"
                className="ui-button"
                onClick={() => {
                  setDraft(null);
                  setError("");
                }}
              >
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      ) : (
        selected && (
          <section className="ui-panel">
            <h2>{selected.node_name}</h2>
            <dl className="farm-facts">
              <div>
                <dt>Assigned plot</dt>
                <dd>
                  {plots.find((p) => p.plot_id === selected.plot_id)
                    ?.plot_name || "Unavailable"}
                </dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>
                  <NodeStatus node={selected} />
                  {selected.connection === "SETUP" && (
                    <span className="node-state-help">
                      Turn on the sensor and let it send one event. It will
                      show as Working after its first data arrives.
                    </span>
                  )}
                  {selected.connection === "QUIET" && (
                    <span className="node-state-help">
                      No data for over a day. Check the sensor’s power and
                      signal. (A quiet day with no falling fruit can also cause
                      this.)
                    </span>
                  )}
                </dd>
              </div>
              <div>
                <dt>Location</dt>
                <dd>
                  {nodeLocation(selected.latitude, selected.longitude)
                    ? `${selected.latitude}, ${selected.longitude} · ${
                        selected.location_source === "FARMER"
                          ? "pinned by you"
                          : "sent by the device"
                      }${selected.location_recorded_at ? ` on ${farmDate(selected.location_recorded_at)}` : ""}`
                    : "Not set. Tap Edit node to pin it on the map."}
                </dd>
              </div>
            </dl>
            <div className="ui-actions">
              <button
                className="ui-button"
                disabled={saving || unavailable}
                onClick={() => edit(selected)}
              >
                Edit node
              </button>
              <button
                className="ui-button"
                disabled={saving || unavailable}
                onClick={() => changeNode()}
              >
                {selected.is_active === false ? "Enable node" : "Disable node"}
              </button>
              <button
                className="ui-button"
                disabled={saving || unavailable}
                onClick={() => changeNode(true)}
              >
                Delete node
              </button>
              {mode === "simulation" && (
                <button
                  className="ui-button"
                  disabled={selected.is_active === false}
                  onClick={() => simulate("candidate")}
                >
                  Simulate candidate event
                </button>
              )}
              <button className="ui-button" onClick={() => setSelectedId("")}>
                Close details
              </button>
            </div>
          </section>
        )
      )}
    </>
  );
}