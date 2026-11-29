import { nodeState } from "../services/nodeStatus";

// Status pill + "last data" line. Text, not colour alone, carries the meaning.
export default function NodeStatus({ node }) {
  const state = nodeState(node);
  return (
    <span className="node-status">
      <span className={`node-state node-state-${state.tone}`}>
        {state.label}
      </span>
      {state.detail && <span className="node-state-detail">{state.detail}</span>}
    </span>
  );
}
