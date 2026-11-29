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
  const { mode, error, revision } = useFarm();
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
      {mode === "simulation" && error && (
        <p className="ui-notice ui-error" role="alert">
          {error}
        </p>
      )}
      <Component key={`${mode}:${revision}`} />
    </section>
  );
}
