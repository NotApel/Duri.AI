-- One row per AI retraining run, written by backend/ai/retrain-model.py.
-- Lets the Training page show real start/finish times and accuracy history
-- instead of only the latest value in ai_status. Only the backend's service
-- key reads or writes it (RLS on, no policies).
CREATE TABLE IF NOT EXISTS ai_training_run (
  run_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  status VARCHAR(20) NOT NULL DEFAULT 'training'
    CHECK (status IN ('training', 'completed', 'failed')),
  trigger VARCHAR(20) NOT NULL DEFAULT 'scheduled'
    CHECK (trigger IN ('scheduled', 'manual')),
  accuracy NUMERIC(5,2) CHECK (accuracy BETWEEN 0 AND 100),
  durian_images INTEGER CHECK (durian_images >= 0),
  not_durian_images INTEGER CHECK (not_durian_images >= 0),
  validation_images INTEGER CHECK (validation_images >= 0),
  model_version TEXT,
  model_url TEXT,
  message TEXT
);
CREATE INDEX IF NOT EXISTS ai_training_run_started_idx ON ai_training_run(started_at DESC);
ALTER TABLE ai_training_run ENABLE ROW LEVEL SECURITY;
