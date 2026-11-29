// One place that turns a node's connection into farmer-facing words.
// Backend states (farmRoutes.js): SETUP = registered but the hardware has never
// sent data; ACTIVE = sent data (event or heartbeat) recently; QUIET = has sent
// data before but nothing recently; DISABLED = turned off by the farmer.
import { farmDate } from "./farmData";

export const NODE_STATES = {
  ACTIVE: { label: "Working", tone: "good" },
  QUIET: { label: "Check device", tone: "warn" },
  SETUP: { label: "Waiting for setup", tone: "idle" },
  DISABLED: { label: "Disabled", tone: "idle" },
};

export function nodeState(node) {
  let key = node.connection;
  if (!NODE_STATES[key]) {
    // Practice-mode nodes have no connection field: derive it.
    if (node.is_active === false) key = "DISABLED";
    else if (node.status === "ONLINE") key = "ACTIVE";
    else key = node.last_ping_at ? "QUIET" : "SETUP";
  }
  const lastHeard = node.last_heard_at || node.last_ping_at || null;
  const detail =
    key === "SETUP"
      ? "No data received from this sensor yet."
      : lastHeard
        ? `Last data ${farmDate(lastHeard)}`
        : "";
  return { key, ...NODE_STATES[key], detail };
}

export function countNodeStates(nodes) {
  const counts = { ACTIVE: 0, QUIET: 0, SETUP: 0, DISABLED: 0 };
  for (const node of nodes) counts[nodeState(node).key] += 1;
  return counts;
}
