-- Who supplied a node's coordinates: the device itself (GPS in its heartbeat)
-- or the farmer (pinned on the map / phone GPS when registering the node).
-- Existing coordinates came from device heartbeats, so they are marked DEVICE.
DO $$
BEGIN
 IF to_regclass('sensor_node') IS NOT NULL THEN
  ALTER TABLE sensor_node ADD COLUMN IF NOT EXISTS location_source VARCHAR(10)
    CHECK (location_source IN ('DEVICE', 'FARMER'));
  UPDATE sensor_node SET location_source = 'DEVICE'
   WHERE location_source IS NULL AND latitude IS NOT NULL AND longitude IS NOT NULL;
 END IF;
END $$;
