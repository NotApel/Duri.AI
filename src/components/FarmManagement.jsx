import { Link } from "react-router-dom";
import { useFarm } from "../services/FarmContext";
import PlotManagement from "./PlotManagement";
import NodeManagement from "./NodeManagement";
import Notifications from "./Notifications";
import "./FarmManagement.css";
const pages = {
  plots: ["Farm plots", PlotManagement],
  nodes: ["Node Status", NodeManagement],
  notifications: ["Notifications", Notifications],
};
export default function FarmManagement({ page }) {
  const { mode, setMode, dispatch, error, revision } = useFarm();
  const [title, Component] = pages[page];
  return (
    <section className="ui-page farm-management">
      <header className="ui-page-header">
        <h1>{title}</h1>
        <div className="ui-actions">
          {page !== "plots" && (
            <Link className="ui-button" to="/plots">
              Manage plots
            </Link>
          )}
          {page !== "nodes" && (
            <Link className="ui-button" to="/nodes">
              Manage nodes
            </Link>
          )}
          {page !== "notifications" && (
            <Link className="ui-button" to="/notifications">
              Notifications
            </Link>
          )}
        </div>
      </header>
      <div className="farm-source">
        <label className="ui-field" htmlFor="farm-source">
          Show
          <select
            id="farm-source"
            value={mode}
            onChange={(e) => setMode(e.target.value)}
          >
            <option value="backend">My orchard (real data)</option>
            <option value="simulation">Practice mode</option>
          </select>
        </label>
        <p className="ui-notice">
          {mode === "simulation"
            ? "Practice mode · saved only on this device. No real sensors are used. Detections and Harvest Logs always show your real orchard."
            : "Your real orchard. Sensor status and locations come from your devices or the pins you set."}
        </p>
        {mode === "simulation" && (
          <button
            className="ui-button"
            onClick={() => {
              if (
                window.confirm(
                  "Clear all practice plots, sensors, detections and notifications? Your real orchard data is not affected.",
                )
              )
                dispatch({ type: "reset" });
            }}
          >
            Clear practice data
          </button>
        )}
      </div>
      {mode === "simulation" && error && (
        <p className="ui-notice ui-error" role="alert">
          {error}
        </p>
      )}
      <Component key={`${mode}:${revision}`} />
    </section>
  );
}
