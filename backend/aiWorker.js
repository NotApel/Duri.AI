const { runInference } = require("./aiInference");
const { classify } = require("./detectionPolicy");
const pool = require("./db");

let running = false; // true while a tick is still working

async function tick() {
  if (running) return; // previous tick still working, skip this one
  running = true;
  try {
    // 1. Ambil detection yang dah masuk lebih 10 saat (bagi masa bridge upload gambar)
    const { rows } = await pool.query(
      `SELECT detection_id
         FROM detection
        WHERE detection_status = 'processing'
          AND detection_at < NOW() - INTERVAL '10 seconds'
        ORDER BY detection_at ASC
        LIMIT 5`,
    );

    if (rows.length === 0) return; // Kalau takde, diam je

    console.log(`[aiWorker] Found ${rows.length} processing detection(s).`);

    for (const { detection_id } of rows) {
      try {
        // 2. Ambil gambar dari detection_image
        const { rows: imgs } = await pool.query(
          `SELECT image_path
             FROM detection_image
            WHERE detection_id = $1
            ORDER BY sequence_number ASC`,
          [detection_id],
        );

        if (!imgs.length) {
          // Tiada gambar → tak boleh proses, biar farmer review manual
          await pool.query(
            `UPDATE detection
                SET detection_status = 'PENDING', verify_required = TRUE
              WHERE detection_id = $1`,
            [detection_id],
          );
          continue;
        }

        // 3. Download gambar dan jalankan AI
        const buffers = await Promise.all(
          imgs.map(async (img) =>
            Buffer.from(await (await fetch(img.image_path)).arrayBuffer()),
          ),
        );

        const { prediction, confidence } = await runInference(buffers);
        const outcome = classify(prediction, confidence);

        // 4. Update database dengan result AI
        await pool.query(
          `UPDATE detection
              SET prediction = $1,
                  confidence = $2,
                  verify_required = $3,
                  detection_status = $4
            WHERE detection_id = $5`,
          [prediction, confidence, outcome.verifyRequired, outcome.status, detection_id],
        );

        console.log(
          `[aiWorker] #${detection_id} → ${prediction} ${confidence}% (${outcome.status})`,
        );
      } catch (err) {
        console.error(`[aiWorker] #${detection_id} failed:`, err.message);
        // Jangan stuck selamanya — lepaskan ke farmer review
        await pool
          .query(
            `UPDATE detection
                SET detection_status = 'PENDING', verify_required = TRUE
              WHERE detection_id = $1 AND detection_status = 'processing'`,
            [detection_id],
          )
          .catch(() => {});
      }
    }
  } catch (err) {
    // Safety net: kalau query database utama gagal, log je jangan biar server mati
    console.error("[aiWorker] Critical DB error in tick:", err.message);
  } finally {
    running = false;
  }
}

let timer;
function startAiWorker() {
  timer = setInterval(tick, 8000);
  console.log("[aiWorker] started");
}
function stopAiWorker() {
  if (timer) clearInterval(timer);
}

module.exports = { startAiWorker, stopAiWorker };