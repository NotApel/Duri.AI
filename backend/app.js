// main file for backend duri.ai
// guna node.js + postgres
// so dlm ni urus semua API endpoint untuk frontend and hardware

const dotenv = require("dotenv");
dotenv.config(); // 1. Panggil dotenv paling atas sekali

const express = require("express");
const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage() });
const app = express(); // 2. Wujudkan express app sekali sahaja di sini
const { createClient } = require("@supabase/supabase-js");
const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const cors = require("cors");
const enabled = process.env.PUSH_ENABLED === "true"; // Betulkan dari env kepada process.env
const { startAiWorker, stopAiWorker } = require("./aiWorker");
const modelSync = require("./modelSync").createModelSync();

// Shared PostgreSQL configuration supports local DB_* and verified Supabase TLS.
const pool = require("./db");
const { createStorage } = require("./storage");
const { createPushRoutes, createPushWorker, pushConfig, enqueueNotification } = require("./push");
const { classify } = require("./detectionPolicy");
const { runInference } = require("./aiInference");
const { createProcessedEventRoutes } = require("./processedEvents");

const storage = createStorage();
const push = pushConfig(process.env);
const pushWorker = createPushWorker(pool, push);

app.set("trust proxy", process.env.NODE_ENV === "production" ? 1 : false);

// Setup middleware asas
// 1. CORS (bagi izin frontend (REACT) panggil API backend)
const frontendOrigins = (
  process.env.FRONTEND_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173"
)
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
app.use(cors({ origin: frontendOrigins, credentials: true }));

// 2. JSON parser (translate data JSON dari frontend ke (req.body))
app.use(express.json({ limit: "50mb" }));

app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

// middleware hardware: esp32 (Device API Key)
const { legacyDevicesEnabled } = require("./deviceAuth");

const deviceAuth = (req, res, next) => {
  // Semak secara dinamik setiap kali request diterima
  if (!legacyDevicesEnabled()) {
    return res.status(410).json({
      error:
        "Legacy device routes are disabled. Use a provisioned gateway and POST /api/device/events.",
    });
  }

  const apiKey = req.headers["x-api-key"];
  if (!apiKey || apiKey !== process.env.DEVICE_API_KEY) {
    return res.status(401).json({ error: "Invalid API key." });
  }
  
  next();
};

const { createAuth, migrateAuth } = require("./auth");
const { createFarmRoutes } = require("./farmRoutes");
const { createDetectionRoutes } = require("./detectionRoutes");

// authentication router
// handle login,register dari auth.js
const { router: authRouter, authenticate: auth } = createAuth(pool);
app.use("/api/auth", authRouter);
app.use("/api", createPushRoutes(pool, auth, push));

// Authenticate the Pi before parsing its bounded image payload.
app.use("/api/device", createProcessedEventRoutes(pool, storage));

// Retired device writes are rejected before parsing their large legacy bodies.
app.use(
  ["/api/sensor-readings", "/api/device/detections", "/api/fusion-event"],
  (req, res, next) =>
    req.method === "POST" ? deviceAuth(req, res, next) : next(),
);

// check health
// check backend hidup n connected x?
app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT NOW()");
    res.json({
      status: "OK",
      message: "Duri.AI Backend is running! Database connected.",
    });
  } catch {
    res
      .status(500)
      .json({ status: "ERROR", message: "Database connection failed." });
  }
});

// 1. farmer endpoint - table farmer
// dpt profil farmer yang sedang login
app.get(["/api/farmer", "/api/farmers"], auth, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT farmer_id, full_name, username, email, phone_number, created_at, updated_at FROM farmer WHERE farmer_id = $1",
      [req.farmer.id], // dari token JWT
    );
    res.json(result.rows);
  } catch {
    res.status(500).json({ error: "Failed to fetch farmers." });
  }
});

// dpt maklumat farmer guna ID
app.get(["/api/farmer/:id", "/api/farmers/:id"], auth, async (req, res) => {
  try {
    const { id } = req.params;

    // check if farmer tu access data dia or org lain
    if (String(id) !== String(req.farmer.id)) {
      return res
        .status(403)
        .json({ error: "Access denied. You can only view your own data." });
    }

    const result = await pool.query(
      "SELECT farmer_id, full_name, username, email, phone_number, created_at, updated_at FROM farmer WHERE farmer_id = $1",
      [req.params.id],
    );
    if (result.rows.length === 0)
      return res.status(404).json({ error: "Farmer not found." });
    res.json(result.rows[0]);
  } catch {
    res.status(500).json({ error: "Failed to fetch farmer." });
  }
});

// ============================================================
// GAMBAR DETECTION
// Bucket 'durian-captures' ialah PUBLIC, jadi guna URL dalam
// detection_image terus (tak perlu signing).
// MESTI diletak SEBELUM createDetectionRoutes supaya route ini
// yang jawab dulu (Express jawab ikut turutan).
// ============================================================
app.get("/api/detections/:id/images", auth, async (req, res) => {
  try {
    const detectionId = Number(req.params.id);
    if (!Number.isSafeInteger(detectionId))
      return res.status(400).json({ error: "Invalid detection ID." });

    // Pastikan detection ni milik farmer yang login
    const owned = await pool.query(
      `SELECT 1
         FROM detection d
         JOIN sensor_reading sr ON sr.reading_id = d.reading_id
         JOIN sensor_node sn ON sn.node_id = sr.node_id
         JOIN farm_plot fp ON fp.plot_id = sn.plot_id
        WHERE d.detection_id = $1 AND fp.farmer_id = $2`,
      [detectionId, req.farmer.id],
    );
    if (!owned.rows.length)
      return res.status(404).json({ error: "Detection not found." });

    const result = await pool.query(
      `SELECT image_id, image_path, sequence_number, is_selected
         FROM detection_image
        WHERE detection_id = $1
        ORDER BY sequence_number ASC`,
      [detectionId],
    );

    res.json(result.rows);
  } catch (err) {
    console.error("Fetch detection images error:", err.message);
    res.status(500).json({ error: "Failed to fetch detection images." });
  }
});

// Farm configuration, device locations and detection history.
app.use("/api", createFarmRoutes(pool, auth, deviceAuth));
app.use("/api", createDetectionRoutes(pool, auth, storage));

// Farmer sessions can review detections, but cannot assert machine predictions.
app.post(["/api/detection", "/api/detections"], auth, (_req, res) =>
  res.status(410).json({
    error:
      "Manual detection creation is retired. Send processed events through POST /api/device/events using a provisioned gateway credential.",
  }),
);

// 6. feedback category endpoints - table feedback category
// dpt senarai feedback category
app.get(
  ["/api/feedback-category", "/api/feedback-categories"],
  async (req, res) => {
    try {
      const result = await pool.query(
        "SELECT * FROM feedback_category ORDER BY category_id ASC",
      );
      res.json(result.rows);
    } catch (error) {
      console.error("Get feedback categories error:", error);
      res.status(500).json({ error: "Failed to fetch feedback categories." });
    }
  },
);

// 7. detection feedback endpoints - table detection feedback
app.get(
  ["/api/training-queue", "/api/training_queue"],
  auth,
  async (req, res) => {
    try {
      const result = await pool.query(
        "SELECT tq.* FROM training_queue tq JOIN detection_feedback df ON df.feedback_id=tq.feedback_id WHERE df.farmer_id=$1 ORDER BY tq.queue_at DESC,tq.queue_id DESC LIMIT 20",
        [req.farmer.id],
      );
      res.json(result.rows);
    } catch {
      res.status(500).json({ error: "Failed to fetch training queue." });
    }
  },
);

// 9. notification endpoint - table notification
// dpt all the noti
app.get(["/api/notification", "/api/notifications"], auth, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT * FROM notification WHERE farmer_id = $1 ORDER BY created_at DESC LIMIT 50",
      [req.farmer.id],
    );
    res.json(result.rows);
  } catch (error) {
    console.error("Get notification error:", error);
    res.status(500).json({ error: "Failed to fetch notifications." });
  }
});

// Mark notification as read
app.patch("/api/notifications/:notificationId/read", auth, async (req, res) => {
  try {
    const { notificationId } = req.params;

    const result = await pool.query(
      `UPDATE notification 
       SET is_read = TRUE 
       WHERE notification_id = $1 AND farmer_id = $2 
       RETURNING *`,
      [notificationId, req.farmer.id],
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Notification not found." });
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error("Mark read error:", error);
    res.status(500).json({ error: "Failed to mark notification as read." });
  }
});

// Delete a notification. Related push_delivery jobs are removed first since
// they reference the notification; the underlying detection is untouched.
app.delete("/api/notifications/:notificationId", auth, async (req, res) => {
  let client;
  try {
    const { notificationId } = req.params;
    client = await pool.connect();
    await client.query("BEGIN");
    const owned = await client.query(
      "SELECT 1 FROM notification WHERE notification_id=$1 AND farmer_id=$2 FOR UPDATE",
      [notificationId, req.farmer.id],
    );
    if (!owned.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Notification not found." });
    }
    await client.query(
      "DELETE FROM push_delivery WHERE notification_id=$1",
      [notificationId],
    );
    await client.query(
      "DELETE FROM notification WHERE notification_id=$1 AND farmer_id=$2",
      [notificationId, req.farmer.id],
    );
    await client.query("COMMIT");
    res.json({ message: "Notification deleted." });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("Delete notification error:", error.code || error.message);
    res.status(500).json({ error: "Failed to delete notification." });
  } finally {
    client?.release();
  }
});

// Permanently delete a detection log. The database cascades this to its
// images, feedback, notification and gateway_event rows (confirmed via
// pg_constraint: detection_image, detection_feedback, notification and
// gateway_event are all ON DELETE CASCADE from detection). This destroys
// the farmer-feedback history tied to that event, which the AI training
// pipeline uses, so this cannot be undone and should be used sparingly.
// Storage files in Supabase Storage (detection_image.storage_path) are not
// removed by this; only the database rows are deleted.
app.delete("/api/detections/:detectionId", auth, async (req, res) => {
  try {
    const detectionId = Number(req.params.detectionId);
    if (!Number.isSafeInteger(detectionId))
      return res.status(400).json({ error: "Invalid detection ID." });
    const result = await pool.query(
      `DELETE FROM detection d
       USING sensor_reading sr, sensor_node sn, farm_plot fp
       WHERE d.reading_id = sr.reading_id
         AND sr.node_id = sn.node_id
         AND sn.plot_id = fp.plot_id
         AND d.detection_id = $1
         AND fp.farmer_id = $2
       RETURNING d.detection_id`,
      [detectionId, req.farmer.id],
    );
    if (!result.rows.length)
      return res.status(404).json({ error: "Detection not found." });
    res.json({ message: "Detection deleted." });
  } catch (error) {
    if (error.code === "23503")
      return res.status(409).json({
        error:
          "This detection has related records that cannot be removed automatically. Please try again or contact support.",
      });
    console.error("Delete detection error:", error.code || error.message);
    res.status(500).json({ error: "Failed to delete detection." });
  }
});

// 10. analytics endpoint
// dpt analytics stat
app.get("/api/analytics/stats", auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT count(*)::int AS total,
      count(*) FILTER (WHERE d.detection_status='VERIFIED')::int AS verified,
      count(*) FILTER (WHERE d.detection_status='REJECTED')::int AS rejected,
      count(*) FILTER (WHERE d.detection_status='PENDING')::int AS pending
      FROM detection d JOIN sensor_reading sr ON sr.reading_id=d.reading_id
      JOIN sensor_node sn ON sn.node_id=sr.node_id JOIN farm_plot fp ON fp.plot_id=sn.plot_id
      WHERE fp.farmer_id=$1`,
      [req.farmer.id],
    );
    res.json(result.rows[0]);
  } catch {
    res.status(500).json({ error: "Failed to fetch stats." });
  }
});

// Daily detection counts for the last 7 days (Malaysia time), including days
// with zero detections, for the dashboard's harvest trend chart.
app.get("/api/analytics/daily", auth, async (req, res) => {
  try {
    const result = await pool.query(
      `WITH days AS (
         SELECT generate_series(
           (NOW() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - INTERVAL '6 days',
           (NOW() AT TIME ZONE 'Asia/Kuala_Lumpur')::date,
           INTERVAL '1 day'
         )::date AS day
       ),
       counts AS (
         SELECT (d.detection_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date AS day,
                count(*)::int AS total
         FROM detection d
         JOIN sensor_reading sr ON sr.reading_id = d.reading_id
         JOIN sensor_node sn ON sn.node_id = sr.node_id
         JOIN farm_plot fp ON fp.plot_id = sn.plot_id
         WHERE fp.farmer_id = $1
           AND d.detection_at >= NOW() - INTERVAL '7 days'
         GROUP BY 1
       )
       SELECT to_char(days.day, 'YYYY-MM-DD') AS date,
              to_char(days.day, 'Dy') AS label,
              COALESCE(counts.total, 0)::int AS total
       FROM days LEFT JOIN counts ON counts.day = days.day
       ORDER BY days.day ASC`,
      [req.farmer.id],
    );
    res.json(result.rows);
  } catch {
    res.status(500).json({ error: "Failed to fetch daily detection counts." });
  }
});

const trainingRouter = require("./trainingRoutes").createTrainingRoutes(
  pool,
  auth,
);
app.use("/api", trainingRouter);

// Disabled nodes retain history but cannot submit new device reports.
app.use(
  ["/api/sensor-readings", "/api/device/detections", "/api/fusion-event"],
  deviceAuth,
  async (req, res, next) => {
    if (req.method !== "POST") return next();
    const nodeId = req.body?.node_id;
    if (
      (typeof nodeId === "number" && !Number.isSafeInteger(nodeId)) ||
      !require("./apiHelpers").id(String(nodeId ?? ""))
    )
      return res.status(400).json({ error: "Invalid node ID." });
    try {
      const active = await pool.query(
        "SELECT 1 FROM sensor_node WHERE node_id=$1 AND is_active=TRUE",
        [nodeId],
      );
      if (!active.rows.length)
        return res.status(404).json({ error: "Active node not found." });
      next();
    } catch {
      res.status(503).json({ error: "Unable to check node availability. Please try again." });
    }
  },
);

// ============================================================
// HARDWARE ENDPOINTS
// ============================================================
app.post("/api/sensor-readings", deviceAuth, async (req, res) => {
  try {
    const { node_id, amplitude, frequency, duration } = req.body;
    if (!node_id || amplitude === undefined || frequency === undefined)
      return res.status(400).json({ error: "Missing required fields." });

    const result = await pool.query(
      `INSERT INTO sensor_reading (node_id, amplitude, frequency, duration, recorded_at) VALUES ($1, $2, $3, $4, NOW()) RETURNING *`,
      [node_id, amplitude, frequency, duration || null],
    );
    res
      .status(201)
      .json({ message: "Sensor reading saved.", reading: result.rows[0] });
  } catch {
    res.status(500).json({ error: "Failed to save sensor reading." });
  }
});

// 12. image detection endpoint - esp32 cam
app.post("/api/device/detections", deviceAuth, async (req, res) => {
  let client;
  try {
    const { node_id, prediction, confidence, image_base64 } = req.body;
    if (!node_id || !prediction || confidence === undefined)
      return res.status(400).json({ error: "Missing required fields." });
    if (
      !["DURIAN", "NOT_DURIAN"].includes(String(prediction).toUpperCase()) ||
      !Number.isFinite(Number(confidence))
    )
      return res
        .status(400)
        .json({ error: "Prediction and confidence are required." });
    const outcome = classify(String(prediction).toUpperCase(), Number(confidence));

    client = await pool.connect();
    await client.query("BEGIN");

    const readingQuery = await client.query(
      `SELECT reading_id FROM sensor_reading WHERE node_id = $1 ORDER BY recorded_at DESC LIMIT 1`,
      [node_id],
    );
    if (readingQuery.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "No sensor reading found." });
    }

    const reading_id = readingQuery.rows[0].reading_id;

    let image_urls = [];
    if (image_base64) {
      image_urls = [
        `/uploads/detection_dev_1.jpg`,
        `/uploads/detection_dev_2.jpg`,
        `/uploads/detection_dev_3.jpg`,
        `/uploads/detection_dev_4.jpg`,
        `/uploads/detection_dev_5.jpg`
      ];
    }

    const detectionResult = await client.query(
      `INSERT INTO detection (reading_id, prediction, confidence, verify_required, detection_status, detection_at, image_urls) VALUES ($1, $2, $3, $4, $5, NOW(), $6) RETURNING *`,
      [
        reading_id,
        prediction.toUpperCase(),
        confidence,
        outcome.verifyRequired,
        outcome.status,
        image_urls,
      ],
    );

    await client.query("COMMIT");
    res.status(201).json({
      message: "Detection processed.",
      detection: detectionResult.rows[0],
    });
  } catch {
    if (client) await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: "Failed to process detection." });
  } finally {
    client?.release();
  }
});

// 13. sensor fusion endpoint - vibrate + cam
app.post("/api/fusion-event", deviceAuth, async (req, res) => {
  let client;
  try {
    const { node_id, amplitude, prediction, confidence, image_base64 } =
      req.body;
    if (!node_id || amplitude === undefined || !prediction)
      return res.status(400).json({ error: "Missing required fields." });
    if (
      !["DURIAN", "NOT_DURIAN"].includes(String(prediction).toUpperCase()) ||
      !Number.isFinite(Number(confidence))
    )
      return res
        .status(400)
        .json({ error: "Prediction and confidence are required." });

    client = await pool.connect();
    await client.query("BEGIN");

    const readingResult = await client.query(
      `INSERT INTO sensor_reading (node_id, amplitude, frequency, duration, recorded_at)
       VALUES ($1, $2, $3, $4, NOW()) RETURNING *`,
      [node_id, amplitude, 50.0, 1.0],
    );
    const reading_id = readingResult.rows[0].reading_id;

    const outcome = classify(prediction.toUpperCase(), Number(confidence));
    const detection_status = outcome.status;
    const verify_required = outcome.verifyRequired;

    let image_urls = [];
    if (image_base64) {
      image_urls = [
        `/uploads/detection_event_1.jpg`,
        `/uploads/detection_event_2.jpg`,
        `/uploads/detection_event_3.jpg`,
        `/uploads/detection_event_4.jpg`,
        `/uploads/detection_event_5.jpg`
      ];
    }

    const detectionResult = await client.query(
      `INSERT INTO detection (reading_id, prediction, confidence, verify_required, detection_status, detection_at, image_urls) VALUES ($1, $2, $3, $4, $5, NOW(), $6) RETURNING *`,
      [
        reading_id,
        prediction.toUpperCase(),
        confidence || 0,
        verify_required,
        detection_status,
        image_urls,
      ],
    );
    const detection_id = detectionResult.rows[0].detection_id;

        let notificationCreated = false;
    const farmerQuery = await client.query(
      `SELECT fp.farmer_id FROM farm_plot fp JOIN sensor_node sn ON sn.plot_id = fp.plot_id WHERE sn.node_id = $1`,
      [node_id],
    );
    if (farmerQuery.rows.length > 0) {
      const farmerId = farmerQuery.rows[0].farmer_id;
      const title = detection_status === "VERIFIED" ? "Durian detected!" : "New detection received";
      const message = detection_status === "VERIFIED"
        ? `Falling durian detected with ${confidence}% confidence.`
        : `New event received (${detection_status}). Open it to review and give feedback.`;
      const notifResult = await client.query(
        `INSERT INTO notification (detection_id, farmer_id, title, message_noti, is_read)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (detection_id) DO UPDATE SET title = EXCLUDED.title, message_noti = EXCLUDED.message_noti
         RETURNING notification_id`,
        [detection_id, farmerId, title, message, false],
      );
      await enqueueNotification(client, notifResult.rows[0].notification_id, farmerId);
      notificationCreated = true;
    }
    await client.query("COMMIT");
    res.status(201).json({
      message: "Fusion processed.",
      fusion_result: {
        detection_id,
        vibration_amplitude: amplitude,
        ai_prediction: prediction,
        final_status: detection_status,
        notification_triggered: notificationCreated,
      },
    });
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("Fusion Error:", err);
    res.status(500).json({ error: "Failed to process sensor fusion." });
  } finally {
    client?.release();
  }
});

// ============================================================
// ENDPOINT UNTUK IOT BRIDGE (Terima Gambar + Trigger Notif)
// ============================================================
app.post('/api/upload-event', deviceAuth, upload.array('images', 5), async (req, res) => {
  let client;
  try {
    const { node_id, amplitude, frequency, duration, prediction: clientPrediction, confidence: clientConfidence } = req.body;
    const files = req.files;

    // Jika tiada gambar dilampirkan, kita benarkan juga supaya bridge tak gagal (fallback array kosong)
    const imageFiles = files || [];

    const activeNodeId = node_id ? parseInt(node_id, 10) : 1;
    const parsedAmplitude = amplitude ? parseFloat(amplitude) : 0.0;
    
    // The bridge only uploads images and vibration. The AI model reads the images
    // and returns the prediction and confidence. Never invent them. A result sent
    // by the bridge is used only when it is complete.
    let prediction = String(clientPrediction || "").toUpperCase();
    let confidence = parseFloat(clientConfidence);
    if (
      !["DURIAN", "NOT_DURIAN"].includes(prediction) ||
      !Number.isFinite(confidence)
    ) {
      if (!imageFiles.length)
        return res
          .status(400)
          .json({ error: "At least one image is required." });
      try {
        ({ prediction, confidence } = await runInference(
          imageFiles.map((file) => file.buffer),
        ));
      } catch (error) {
        console.error("AI inference failed:", error.message);
        return res
          .status(503)
          .json({ error: "Unable to analyze the images. Please try again." });
      }
    }

    const outcome = classify(prediction, confidence);
    const detection_status = outcome.status;
    const verify_required = outcome.verifyRequired;

    client = await pool.connect();
    await client.query("BEGIN");

    // 1. Simpan Data Sensor
    const readingResult = await client.query(
      `INSERT INTO sensor_reading (node_id, amplitude, frequency, duration, recorded_at) 
       VALUES ($1, $2, $3, $4, NOW()) RETURNING *`,
      [activeNodeId, parsedAmplitude, frequency ? parseFloat(frequency) : 50.0, duration ? parseFloat(duration) : 1.0]
    );
    const reading_id = readingResult.rows[0].reading_id;

    // 2. SIMPAN REKOD DETECTION DULU SUPAYA DAPAT detection_id
    const detectionResult = await client.query(
      `INSERT INTO detection (reading_id, prediction, confidence, verify_required, detection_status, detection_at, image_urls) 
       VALUES ($1, $2, $3, $4, $5, NOW(), $6) RETURNING *`,
      [reading_id, prediction, confidence, verify_required, detection_status, []] 
    );
    const detection_id = detectionResult.rows[0].detection_id;

    // 3. UPLOAD GAMBAR KE SUPABASE STORAGE (Jika ada)
    const BUCKET_NAME = 'durian-captures';
    let image_urls = [];

    for (let i = 0; i < imageFiles.length; i++) {
      const file = imageFiles[i];
      const timeStamp = Date.now();
      const fileName = `detection_${detection_id}_${i + 1}_${timeStamp}.jpg`;

      const { data: uploadData, error: storageError } = await supabaseAdmin.storage
        .from(BUCKET_NAME)
        .upload(fileName, file.buffer, { contentType: file.mimetype });

      if (!storageError) {
        const { data: publicUrlData } = supabaseAdmin.storage
          .from(BUCKET_NAME)
          .getPublicUrl(fileName);
        
        const publicUrl = publicUrlData.publicUrl;
        image_urls.push(publicUrl);

        // Masukkan ke table detection_image
        await client.query(
          `INSERT INTO detection_image (detection_id, image_path, sequence_number, is_selected) 
           VALUES ($1, $2, $3, $4)`,
          [detection_id, publicUrl, i + 1, i === 0]
        );
      } else {
        console.error("Failed to upload image:", storageError.message);
      }
    }

    // Update column image_urls pada table detection
    if (image_urls.length > 0) {
      await client.query(
        `UPDATE detection SET image_urls = $1 WHERE detection_id = $2`,
        [image_urls, detection_id]
      );
    }

         // 4. NOTIFICATION + PUSH QUEUE (upsert: tepat satu per detection)
    let notificationCreated = false;

    let targetFarmerId = null;
    const farmerQuery = await client.query(
      `SELECT fp.farmer_id FROM farm_plot fp JOIN sensor_node sn ON sn.plot_id = fp.plot_id WHERE sn.node_id = $1`,
      [activeNodeId]
    );
    if (farmerQuery.rows.length > 0) {
      targetFarmerId = farmerQuery.rows[0].farmer_id;
    } else {
      const fallbackFarmer = await client.query(
        `SELECT farmer_id FROM farmer ORDER BY farmer_id ASC LIMIT 1`
      );
      if (fallbackFarmer.rows.length > 0) targetFarmerId = fallbackFarmer.rows[0].farmer_id;
    }

    // A confident NOT_DURIAN is a filtered false trigger, so no alert is sent.
    if (targetFarmerId && outcome.status !== "REJECTED") {
      const needsReview = outcome.status === "PENDING";
      const notiTitle = needsReview ? "Detection needs review" : "Durian detected!";
      const notiMessage = needsReview
        ? `The AI is not sure about this event (${confidence}% confidence). Open it to review and give feedback.`
        : `Falling durian detected with ${confidence}% confidence.`;
      const notifResult = await client.query(
        `INSERT INTO notification (detection_id, farmer_id, title, message_noti, is_read)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (detection_id) DO UPDATE SET title = EXCLUDED.title, message_noti = EXCLUDED.message_noti
         RETURNING notification_id`,
        [detection_id, targetFarmerId, notiTitle, notiMessage, false]
      );
      await enqueueNotification(client, notifResult.rows[0].notification_id, targetFarmerId);
      notificationCreated = true;
    } else if (!targetFarmerId) {
      console.warn(`  [NOTIFICATION WARNING] No farmer found for detection_id: ${detection_id}`);
    }

    await client.query("COMMIT");

    res.status(201).json({
      message: "Event processed successfully.",
      detection_id: detection_id,
      prediction,
      confidence,
      detection_status,
      notification_triggered: notificationCreated,
      images_uploaded: image_urls.length
    });

  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("Bridge Error:", err);
    res.status(500).json({ error: "Failed to process event.", details: err.message });
  } finally {
    client?.release();
  }
});

// ============================================================
// TEST PUSH NOTIFICATION ENDPOINT
// ============================================================
// Sends a test notification to EVERY device this farmer enabled alerts on
// (only registrations whose login is still valid, like real alerts), and
// reports the result per device. Registrations the push service says are gone
// (404/410) are removed.
app.post("/api/test-push", auth, async (req, res) => {
  try {
    if (!push.enabled)
      return res
        .status(503)
        .json({ error: "Push notifications are not configured on the server." });
    const { rows } = await pool.query(
      `SELECT s.subscription_id, s.endpoint, s.p256dh, s.auth, s.vapid_public_key, s.created_at
         FROM push_subscription s
         JOIN farmer_session fs ON fs.token_hash=s.session_token_hash AND fs.farmer_id=s.farmer_id
        WHERE s.farmer_id=$1 AND fs.expires_at>NOW()
        ORDER BY s.created_at DESC`,
      [req.farmer.id],
    );
    if (!rows.length)
      return res.status(404).json({
        error:
          "No device has alerts turned on for this login. Open Settings → Enable harvest alerts on each device.",
      });
    const webPush = require("web-push");
    const payload = JSON.stringify({
      title: "Duri.AI test",
      body: "Notifications are working on this device.",
      farmer_id: String(req.farmer.id), // the service worker only shows the signed-in farmer's alerts
      url: "/notifications",
    });
    const devices = [];
    for (const sub of rows) {
      const device = `${new URL(sub.endpoint).hostname} …${sub.endpoint.slice(-8)}`;
      if (sub.vapid_public_key !== push.publicKey) {
        devices.push({ device, ok: false, reason: "Registered with old push keys. Turn alerts off and on again on this device." });
        continue;
      }
      try {
        const result = await webPush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          payload,
          {
            TTL: 60,
            vapidDetails: {
              subject: push.subject,
              publicKey: push.publicKey,
              privateKey: push.privateKey,
            },
          },
        );
        devices.push({ device, ok: true, status: result.statusCode });
      } catch (error) {
        const status = error.statusCode || null;
        if (status === 404 || status === 410)
          await pool.query("DELETE FROM push_subscription WHERE subscription_id=$1", [sub.subscription_id]);
        devices.push({
          device,
          ok: false,
          status,
          reason:
            status === 404 || status === 410
              ? "This registration no longer exists, so it was removed. Enable alerts again on that device."
              : status === 403 || status === 401
                ? "The push service rejected our keys (VAPID keys changed?). Turn alerts off and on again."
                : "The push service did not accept the message.",
        });
      }
    }
    const sent = devices.filter((d) => d.ok).length;
    res.status(sent ? 200 : 502).json({
      message: `Test notification sent to ${sent} of ${devices.length} device(s).`,
      devices,
    });
  } catch (error) {
    console.error("Test push error:", error.message);
    res.status(500).json({ error: "Failed to send test notification." });
  }
});

// 404 NOT FOUND & ERROR HANDLER
app.use((req, res) => {
  res.status(404).json({ error: "Route not found." });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status === 413 ? 413 : err.status === 400 ? 400 : 500;
  console.error("Request failed:", status, err.code || "REQUEST_ERROR");
  res.status(status).json({
    error:
      status === 413
        ? "Request payload is too large."
        : status === 400
          ? "Invalid request body."
          : "Failed to complete the request.",
  });
});

const PORT = Number(process.env.PORT || 3000);
let server;
let stopping = false;

 async function shutdown() {
  if (stopping) return;
  stopping = true;
  const force = setTimeout(() => process.exit(1), 25000);
  force.unref();
  trainingRouter.stopScheduledTask?.();
  stopAiWorker();                       // <-- TAMBAH SINI
  modelSync.stop();
  const closed = new Promise((resolve) =>
    server ? server.close(resolve) : resolve(),
  );
  await pushWorker.stop();
  await closed;
  await pool.end();
  clearTimeout(force);
}

async function start() {
  try {
    await migrateAuth(pool);
    if (
      push.enabled &&
      !(await pool.query("SELECT to_regclass('push_delivery') AS table_name"))
        .rows[0].table_name
    )
      throw new Error(
        "Push delivery requires the full farm schema. Apply it and restart.",
      );
    server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`Duri.AI Backend running at http://localhost:${PORT}`);
  if (!(
  process.env.NODE_ENV === "test" &&
  process.env.PUSH_WORKER_DISABLED === "true"
)) {
  pushWorker.start();
  modelSync.start();
  startAiWorker();
}
});
    for (const signal of ["SIGINT", "SIGTERM"])
      process.once(signal, () => {
        shutdown().catch(() => process.exit(1));
      });
  } catch (error) {
    console.error("Backend setup failed:", error.code || error.message);
    trainingRouter.stopScheduledTask?.();
    await pool.end();
    process.exitCode = 1;
  }
}

start();