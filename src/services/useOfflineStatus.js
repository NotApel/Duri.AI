import { useEffect, useState } from "react";
import { savedDataInUse } from "./api";
import { offlineSummary } from "./offlineStore";

// Live offline state for banners and the Settings page.
export function useOfflineStatus(farmerId) {
  const [state, setState] = useState({
    online: navigator.onLine !== false,
    showingSaved: savedDataInUse(),
    summary: null,
  });
  useEffect(() => {
    let cancelled = false;
    async function update() {
      const summary = farmerId
        ? await offlineSummary(String(farmerId)).catch(() => null)
        : null;
      if (!cancelled)
        setState({
          online: navigator.onLine !== false,
          showingSaved: savedDataInUse(),
          summary,
        });
    }
    update();
    const events = ["online", "offline", "duriai:offline-changed"];
    events.forEach((name) => window.addEventListener(name, update));
    return () => {
      cancelled = true;
      events.forEach((name) => window.removeEventListener(name, update));
    };
  }, [farmerId]);
  return state;
}
