import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

// Real backend data: one row per day for the last 7 days (Malaysia time),
// from GET /api/analytics/daily. Days with no detections still show as 0.
export default function LiveHarvestChart({ data }) {
  const hasData = Array.isArray(data) && data.length > 0;
  return (
    <section className="ui-panel" aria-label="Weekly detection trend">
      <h2>Weekly detection trend · last 7 days</h2>
      <p className="ui-muted mb-4">
        Detections recorded per day across your plots, Malaysia time.
      </p>
      {hasData ? (
        <div
          className="h-64 w-full"
          role="img"
          aria-label={`Daily detection counts: ${data
            .map((row) => `${row.label} ${row.total}`)
            .join(", ")}.`}
        >
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={data}
              margin={{ top: 12, right: 16, left: -20, bottom: 8 }}
            >
              <CartesianGrid
                stroke="#b6b265"
                strokeDasharray="3 3"
                vertical={false}
              />
              <XAxis dataKey="label" stroke="#37583a" fontSize={12} />
              <YAxis allowDecimals={false} stroke="#37583a" fontSize={12} />
              <Tooltip
                contentStyle={{
                  background: "var(--ui-surface)",
                  border: "1px solid #b6b265",
                  borderRadius: 6,
                  color: "#37583a",
                }}
              />
              <Area
                type="monotone"
                dataKey="total"
                name="Detections"
                stroke="#37583a"
                fill="#b6b265"
                strokeWidth={2}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <p className="ui-notice">
          No detection data is available for the last 7 days.
        </p>
      )}
    </section>
  );
}