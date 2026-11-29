// backend: aiWorker.js
const { runInference } = require("./aiInference");
const { classify } = require("./detectionPolicy");
const pool = require("./db");

async function tick() {
  // Cari detection yang bridge tinggalkan 'processing'
  const { rows } = await pool.query(
  `SELECT detection_id
     FROM detection
    WHERE detection_status = 'processing'
      AND detection_at < NOW() - INTERVAL '10 seconds'  <-- TAMBAH BARIS INI
    ORDER BY detection_at ASC
    LIMIT 5`,
);
  if (rows.length > 0) {
       console.log(`[aiWorker] Found ${rows.length} processing detection(s).`);
    }
  for (const { detection_id } of rows) {
    try {
      // Ambil gambar dari detection_image (bridge isi di sini, bukan image_urls)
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

      const buffers = await Promise.all(
        imgs.map(async (img) =>
          Buffer.from(await (await fetch(img.image_path)).arrayBuffer()),
        ),
      );

      const { prediction, confidence } = await runInference(buffers);
      const outcome = classify(prediction, confidence);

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