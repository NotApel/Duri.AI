const { Router } = require("express");
const rateLimit = require("express-rate-limit");
const { route, fail } = require("./apiHelpers");
const { createClient } = require("@supabase/supabase-js");

// Shown to farmers; keep in sync with the cron in .github/workflows/retrain-ai.yml.
const TRAINING_SCHEDULE = "every Sunday at 2:00 am";
// A run that has not reported progress for this long is treated as stopped,
// so a GitHub job that died silently cannot block the Retrain button forever.
const STALE_RUN_MS = 3 * 60 * 60 * 1000;
const isActive = (row) =>
  Boolean(row) &&
  ["requested", "training"].includes(row.status) &&
  Date.now() - Date.parse(row.updated_at || 0) < STALE_RUN_MS;

function createTrainingRoutes(pool, authenticate) {
  const router = Router();

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabase = (supabaseUrl && supabaseKey) ? createClient(supabaseUrl, supabaseKey) : null;

  // 1. ENDPOINT HISTORY TRAINING
  router.get(
    "/analytics/training",
    authenticate,
    route(async (req, res) => {
      const corrections = await pool.query(
        "SELECT count(*)::int AS count FROM detection_feedback WHERE farmer_id=$1",
        [req.farmer.id],
      );
      const pending = await pool.query(
        "SELECT count(*)::int AS count FROM training_queue tq JOIN detection_feedback df ON df.feedback_id=tq.feedback_id WHERE df.farmer_id=$1 AND tq.queue_status='PENDING'",
        [req.farmer.id],
      );
      // Feedback points: feedback this farmer gave on detections the AI was
      // originally unsure about (verify_required=true, i.e. below the
      // confidence threshold). This rewards resolving genuinely ambiguous
      // cases, which is what feeds the self-learning retraining loop, rather
      // than just counting every feedback submission regardless of value.
      const points = await pool.query(
        `SELECT count(*)::int AS count
           FROM detection_feedback df
           JOIN detection d ON d.detection_id = df.detection_id
          WHERE df.farmer_id = $1 AND d.verify_required = TRUE`,
        [req.farmer.id],
      );
      
      let cloudStatus = "idle";
      let currentAccuracy = null;
      let lastRetrained = null;
      let statusMessage = null;
      let statusUpdatedAt = null;
      let progress = null;
      let runs = [];

      if (supabase) {
        const { data } = await supabase.from('ai_status').select('*').eq('id', 1).single();
        if (data) {
          // A run that stopped reporting is shown as stopped, not "in progress".
          cloudStatus =
            ["requested", "training"].includes(data.status) && !isActive(data)
              ? "failed"
              : data.status;
          currentAccuracy = data.accuracy;
          lastRetrained = data.last_retrained;
          statusMessage =
            cloudStatus === "failed" && data.status !== "failed"
              ? "The last training did not finish. You can start it again."
              : data.message || null;
          statusUpdatedAt = data.updated_at || null;
          progress = Number.isFinite(Number(data.progress)) ? Number(data.progress) : null;
        }
        // Run history (migration 007). Missing table → empty history.
        const history = await supabase
          .from('ai_training_run')
          .select('run_id,started_at,finished_at,status,trigger,accuracy,validation_images,model_version')
          .order('started_at', { ascending: false })
          .limit(20);
        if (!history.error) runs = history.data || [];
      }
      const latestRun = runs[0] || null;
      const evaluations = runs
        .filter((run) => run.status === 'completed' && run.accuracy !== null && run.finished_at)
        .map((run) => ({
          model_version: run.model_version || String(run.run_id),
          evaluated_at: run.finished_at,
          sample_count: run.validation_images,
          accuracy: Number(run.accuracy),
        }));

      const pendingCount = pending.rows[0].count;
      // The farmer has queued feedback but no retrain is running or requested yet.
      const waitingForRetrain = pendingCount > 0 && cloudStatus === "idle";

      res.json({
        totalCorrections: corrections.rows[0].count,
        farmerPoints: points.rows[0].count,
        pendingTraining: pendingCount,
        evaluations,
        currentAccuracy: (currentAccuracy !== null && currentAccuracy !== undefined) ? `${Number(currentAccuracy).toFixed(2)}%` : 'Unavailable',
        // ISO timestamps; the app formats them in Malaysia time.
        lastRetrained: lastRetrained || null,
        retraining_available: true,
        waiting_for_retrain: waitingForRetrain,
        worker: {
          status: cloudStatus,
          message: statusMessage,
          updated_at: statusUpdatedAt,
          progress,
          started_at:
            latestRun && ["requested", "training"].includes(cloudStatus)
              ? latestRun.started_at
              : null,
        },
        weekly_schedule: TRAINING_SCHEDULE,
      });
    })
  );

  // 2. ENDPOINT POLLING (Progress Bar)
  router.get(
    "/analytics/retrain-status",
    authenticate,
    route(async (_req, res) => {
      if (!supabase) return fail(503, "Supabase is not configured.");
      const { data } = await supabase.from('ai_status').select('*').eq('id', 1).single();
      res.json(data || { status: 'idle' });
    })
  );

  // 3. ENDPOINT BUTANG RETRAIN (Trigger GitHub Actions)
  const manualLimit = rateLimit({
    windowMs: 24 * 60 * 60 * 1000,
    limit: 10,
    keyGenerator: (req) => req.farmer.id,
    message: { error: "You can start training up to 10 times a day. Please try again tomorrow." },
  });

  router.post(
    "/analytics/retrain",
    authenticate,
    manualLimit,
    route(async (req, res) => {
      if (!supabase) return fail(503, "Supabase is not configured.");

      const { data: current } = await supabase.from('ai_status').select('status,updated_at').eq('id', 1).single();
      if (isActive(current)) {
        return fail(409, "The AI is already training. Please wait for it to finish.");
      }

      // Update status di Supabase
      const { error } = await supabase
        .from('ai_status')
        .update({ 
          status: 'requested', 
          message: 'Starting training…',
          progress: 0,
          updated_at: new Date().toISOString()
        })
        .eq('id', 1);

      if (error) {
        console.error("Retrain status update failed:", error.message);
        return fail(500, "Training couldn't be started. Please try again later.");
      }

      // Tembak API GitHub Actions
      try {
        const GITHUB_REPO = "NotApel/Duri.AI"; 
        
        const ghRes = await fetch(
          `https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/retrain-ai.yml/dispatches`,
          {
            method: "POST",
            headers: {
              "Accept": "application/vnd.github+json",
              "Authorization": `Bearer ${process.env.GITHUB_TOKEN}`,
              "X-GitHub-Api-Version": "2022-11-28",
              "User-Agent": "DuriAI-Backend"
            },
            body: JSON.stringify({ ref: "main" }) 
          }
        );

        if (!ghRes.ok) {
          const errorData = await ghRes.json().catch(() => ({}));
          console.error("GitHub Response:", ghRes.status, errorData);
          throw new Error(`GitHub API error: ${ghRes.status} - ${errorData.message || 'Unknown'}`);
        }

        res.status(202).json({ message: "Training started. It usually takes 5–15 minutes." });
      } catch (err) {
        console.error("GitHub Trigger Error:", err.message);
        await supabase
          .from('ai_status')
          .update({
            status: 'failed',
            message: "Training couldn't be started. Please try again later.",
            updated_at: new Date().toISOString(),
          })
          .eq('id', 1);
        return fail(500, "Training couldn't be started. Please try again later.");
      }
    })
  );

  return router;
}

module.exports = { createTrainingRoutes };