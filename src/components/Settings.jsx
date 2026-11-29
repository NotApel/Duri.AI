import PushSettings from "./PushSettings";
import OfflineSettings from "./OfflineSettings";
import { CONFIDENCE_THRESHOLD } from "../services/detectionData";
export default function Settings() {
  return (
    <div className="ui-page">
      <header className="ui-page-header">
        <h1>Settings</h1>
      </header>
      <PushSettings />
      <section
        className="ui-panel"
        aria-labelledby="detection-threshold-heading"
      >
        <h2 id="detection-threshold-heading">
          Detection confidence threshold: {CONFIDENCE_THRESHOLD}%
        </h2>
        <p className="ui-setting-description">
          Detections below {CONFIDENCE_THRESHOLD}% confidence are marked for
          your review. Your feedback helps improve the model.
        </p>
      </section>
      <OfflineSettings />
    </div>
  );
}