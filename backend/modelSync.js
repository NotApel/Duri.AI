// Keeps the backend on the latest retrained AI model.
//
// retrain-model.py (GitHub Actions) uploads a new .tflite model to Supabase
// Storage and records it in the `ai_status` table (status, model_url,
// last_retrained, accuracy). This module checks that row, downloads a new
// model with the backend's service key, runs `infer.py --check` on it, and only
// then points inference at it (via MODEL_PATH). A model that fails to download
// or fails the check is never used; the current model keeps running.
//
// Render's disk is not persistent: after a restart the model built into the
// image is used until the first sync downloads the latest one again.
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createClient } = require("@supabase/supabase-js");
const { PYTHON, SCRIPT } = require("./aiInference");

const INTERVAL_MS = Number(process.env.MODEL_SYNC_INTERVAL_MS || 10 * 60 * 1000);
const MODEL_DIR = process.env.MODEL_SYNC_DIR || path.join(os.tmpdir(), "duri-models");
const MAX_MODEL_BYTES = 50 * 1024 * 1024;

// Public Storage URL → { bucket, objectPath }:
// https://<project>.supabase.co/storage/v1/object/public/<bucket>/<path>
function parseModelUrl(url) {
  const match = /\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/([^?]+)/.exec(
    String(url || ""),
  );
  if (!match) return null;
  return { bucket: decodeURIComponent(match[1]), objectPath: decodeURIComponent(match[2]) };
}

function checkModel(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON, [SCRIPT, "--check", file], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 60000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      let result = null;
      try {
        result = JSON.parse(stdout.trim().split("\n").pop());
      } catch {}
      if (code === 0 && result?.ok) return resolve();
      reject(new Error(result?.error || `Model check exited with code ${code}.`));
    });
  });
}

function createModelSync(env = process.env) {
  const enabled =
    env.MODEL_SYNC_ENABLED !== "false" && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY;
  const supabase = enabled ? createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY) : null;
  let activeVersion = null; // last_retrained of the model in use (null = built-in)
  let running = false;
  let timer = null;

  async function syncOnce() {
    if (!supabase || running) return;
    running = true;
    try {
      const { data, error } = await supabase
        .from("ai_status")
        .select("status, model_url, last_retrained, accuracy")
        .eq("id", 1)
        .maybeSingle();
      if (error) throw new Error(`Cannot read ai_status: ${error.message}`);
      if (!data || data.status !== "completed" || !data.model_url || !data.last_retrained) return;
      if (data.last_retrained === activeVersion) return;

      const location = parseModelUrl(data.model_url);
      if (!location) throw new Error(`Unrecognised model_url: ${data.model_url}`);
      const { data: blob, error: downloadError } = await supabase.storage
        .from(location.bucket)
        .download(location.objectPath);
      if (downloadError) throw new Error(`Model download failed: ${downloadError.message}`);
      const bytes = Buffer.from(await blob.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_MODEL_BYTES)
        throw new Error(`Downloaded model has an invalid size (${bytes.length} bytes).`);

      await fs.mkdir(MODEL_DIR, { recursive: true });
      const candidate = path.join(MODEL_DIR, `candidate-${Date.now()}.tflite`);
      await fs.writeFile(candidate, bytes);
      try {
        await checkModel(candidate);
      } catch (checkError) {
        await fs.rm(candidate, { force: true });
        throw new Error(`New model rejected: ${checkError.message}`);
      }
      const active = path.join(MODEL_DIR, "active.tflite");
      await fs.rename(candidate, active); // atomic swap; running inferences keep the old file
      process.env.MODEL_PATH = active; // infer.py child processes read this
      activeVersion = data.last_retrained;
      console.log(
        `[modelSync] Now using model retrained ${data.last_retrained}` +
          (data.accuracy != null ? ` (validation accuracy ${Number(data.accuracy).toFixed(2)}%)` : ""),
      );
    } catch (error) {
      console.error("[modelSync]", error.message, "- keeping the current model.");
    } finally {
      running = false;
    }
  }

  return {
    enabled: Boolean(supabase),
    syncOnce,
    start() {
      if (!supabase) {
        console.log("[modelSync] disabled; using the built-in model.");
        return;
      }
      syncOnce();
      timer = setInterval(syncOnce, INTERVAL_MS);
      timer.unref();
      console.log("[modelSync] started");
    },
    stop() {
      if (timer) clearInterval(timer);
    },
  };
}

module.exports = { createModelSync, parseModelUrl };
