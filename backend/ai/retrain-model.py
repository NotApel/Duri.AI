import os
import shutil
import datetime
import urllib.request
import tensorflow as tf
from supabase import create_client, Client

print("Starting AI retraining on GitHub Actions...")

# ============================================================
# 1. SETUP SUPABASE & UPDATE FUNCTIONS
# ============================================================
SUPABASE_URL = os.environ.get("SUPABASE_URL")
SUPABASE_SERVICE_ROLE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
supabase: Client = create_client(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
ROW_ID = 1

LOCAL_DATASET_DIR = "/tmp/dataset"
LOCAL_DURIAN_DIR = os.path.join(LOCAL_DATASET_DIR, "durian")
LOCAL_NOT_DURIAN_DIR = os.path.join(LOCAL_DATASET_DIR, "not_durian")

# Fungsi untuk update progress kat website React
def update_db(status, message, progress=0, model_url=None, accuracy=None):
    data = {
        "status": status, 
        "message": message, 
        "progress": progress,
        "updated_at": datetime.datetime.now(datetime.timezone.utc).isoformat()
    }
    if model_url: data["model_url"] = model_url
    if accuracy is not None: 
        data["accuracy"] = float(accuracy)
        data["last_retrained"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    
    supabase.table("ai_status").update(data).eq("id", ROW_ID).execute()

# Each run is also recorded in ai_training_run (migration 007) so the app can
# show when it started/finished and the accuracy history. Recording is best
# effort: a missing table must not stop the training itself.
RUN_ID = None
TRIGGER = "manual" if os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch" else "scheduled"


def start_run():
    global RUN_ID
    try:
        rows = supabase.table("ai_training_run").insert({"trigger": TRIGGER}).execute().data
        RUN_ID = rows[0]["run_id"] if rows else None
    except Exception as error:
        print(f"Could not record the training run: {error}")


def finish_run(**fields):
    if RUN_ID is None:
        return
    fields["finished_at"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    try:
        supabase.table("ai_training_run").update(fields).eq("run_id", RUN_ID).execute()
    except Exception as error:
        print(f"Could not update the training run: {error}")


def download_folder_from_supabase(bucket_name, remote_folder, local_folder):
    os.makedirs(local_folder, exist_ok=True)
    print(f"Downloading {remote_folder}...")
    try:
        files = supabase.storage.from_(bucket_name).list(remote_folder)
        for file in files:
            file_name = file['name']
            if file_name.endswith(('.jpg', '.jpeg', '.png')):
                file_path = f"{remote_folder}/{file_name}"
                res = supabase.storage.from_(bucket_name).download(file_path)
                with open(os.path.join(local_folder, file_name), 'wb') as f:
                    f.write(res)
        print(f"Successfully downloaded {remote_folder}.")
    except Exception as e:
        print(f"Error downloading: {e}")

# Farmer feedback → training images.
# correct_detection=TRUE means the farmer confirmed a durian fell (the app
# saves it as label DURIAN); FALSE means it was not a durian (animal, wind,
# rain, ...). Images come from that detection's camera burst, plus the photo a
# farmer attached to the feedback, if any. Only FEEDBACK_IMAGES_PER_DETECTION
# burst frames are used per detection: burst frames are near-identical, and
# using all of them would let copies land in both the training and validation
# split, which makes the reported accuracy look better than it really is.
FEEDBACK_IMAGES_PER_DETECTION = int(os.environ.get("FEEDBACK_IMAGES_PER_DETECTION", "1"))


def _download_image(bucket, path, url):
    if bucket and path:
        return supabase.storage.from_(bucket).download(path)
    if url and str(url).startswith(("http://", "https://")):
        with urllib.request.urlopen(url, timeout=30) as response:
            return response.read()
    return None


def _chunks(items, size=100):
    for start in range(0, len(items), size):
        yield items[start:start + size]


def add_feedback_images():
    """Copies labelled detection images into the local dataset.
    Returns (number of images added, feedback_ids used)."""
    feedback = (
        supabase.table("detection_feedback")
        .select("feedback_id,detection_id,correct_detection,storage_bucket,storage_path")
        .execute()
        .data
        or []
    )
    labels, feedback_ids, conflicts = {}, [], set()
    for row in feedback:
        det = row["detection_id"]
        label = "durian" if row["correct_detection"] else "not_durian"
        if det in labels and labels[det] != label:
            conflicts.add(det)  # farmers disagree: unreliable label, skip it
        labels[det] = label
        feedback_ids.append(row["feedback_id"])
    for det in conflicts:
        labels.pop(det, None)
    if conflicts:
        print(f"Skipping {len(conflicts)} detection(s) with conflicting feedback.")

    images = {}
    for ids in _chunks(list(labels)):
        rows = (
            supabase.table("detection_image")
            .select("detection_id,image_path,storage_bucket,storage_path,sequence_number,is_selected")
            .in_("detection_id", ids)
            .execute()
            .data
            or []
        )
        for row in rows:
            images.setdefault(row["detection_id"], []).append(row)

    added = 0
    for det, label in labels.items():
        folder = LOCAL_DURIAN_DIR if label == "durian" else LOCAL_NOT_DURIAN_DIR
        os.makedirs(folder, exist_ok=True)
        frames = sorted(
            images.get(det, []),
            key=lambda r: (not r.get("is_selected"), r.get("sequence_number") or 99),
        )[:FEEDBACK_IMAGES_PER_DETECTION]
        sources = [(r.get("storage_bucket"), r.get("storage_path"), r.get("image_path")) for r in frames]
        sources += [
            (r.get("storage_bucket"), r.get("storage_path"), None)
            for r in feedback
            if r["detection_id"] == det and r.get("storage_path")
        ]
        for index, (bucket, path, url) in enumerate(sources, 1):
            try:
                data = _download_image(bucket, path, url)
            except Exception as error:
                print(f"Could not download image for detection {det}: {error}")
                continue
            if not data:
                continue
            with open(os.path.join(folder, f"feedback_{det}_{index}.jpg"), "wb") as f:
                f.write(data)
            added += 1
    print(f"Added {added} image(s) from {len(labels)} farmer-labelled detection(s).")
    return added, feedback_ids


def mark_feedback_used(feedback_ids):
    now = datetime.datetime.now(datetime.timezone.utc).isoformat()
    for ids in _chunks(feedback_ids):
        (
            supabase.table("training_queue")
            .update({"queue_status": "COMPLETED", "processed_at": now})
            .in_("feedback_id", ids)
            .eq("queue_status", "PENDING")
            .execute()
        )


# A model below this validation accuracy is not published, so the backend
# keeps using the current one.
MIN_DEPLOY_ACCURACY = float(os.environ.get("MIN_DEPLOY_ACCURACY", "80"))

# ============================================================
# 2. MULA PROSES
# ============================================================
try:
    start_run()
    update_db("training", "Collecting training photos…", 5)
    
    if os.path.exists(LOCAL_DATASET_DIR): shutil.rmtree(LOCAL_DATASET_DIR)
    download_folder_from_supabase("durian-dataset", "durian", LOCAL_DURIAN_DIR)
    download_folder_from_supabase("durian-dataset", "not-durian", LOCAL_NOT_DURIAN_DIR)
    update_db("training", "Adding photos from farmer feedback…", 10)
    _, used_feedback_ids = add_feedback_images()

    # A model cannot learn a class it barely saw, and very small datasets
    # overfit fast. Fail loudly here instead of silently producing a model
    # that always guesses the bigger class.
    durian_count = len(os.listdir(LOCAL_DURIAN_DIR)) if os.path.isdir(LOCAL_DURIAN_DIR) else 0
    not_durian_count = len(os.listdir(LOCAL_NOT_DURIAN_DIR)) if os.path.isdir(LOCAL_NOT_DURIAN_DIR) else 0
    print(f"Dataset size: durian={durian_count}, not_durian={not_durian_count}")
    MIN_PER_CLASS = 30
    if durian_count < MIN_PER_CLASS or not_durian_count < MIN_PER_CLASS:
        raise ValueError(
            f"Not enough photos to train yet: {durian_count} durian and "
            f"{not_durian_count} not-durian photos, at least {MIN_PER_CLASS} of each needed. "
            "Add more photos and try again."
        )
    imbalance_ratio = max(durian_count, not_durian_count) / max(1, min(durian_count, not_durian_count))
    if imbalance_ratio > 3:
        print(
            f"Warning: classes are imbalanced ({durian_count} vs {not_durian_count}). "
            "The model may lean toward the larger class."
        )

    update_db("training", "Getting ready to learn…", 20)
    
    IMG_SIZE = (128, 128) 
    BATCH_SIZE = 8
    # One epoch barely updates the new classifier head at all, which is why
    # earlier runs produced near-50/50, unreliable confidence scores.
    EPOCHS = 30

    train_ds = tf.keras.utils.image_dataset_from_directory(
        LOCAL_DATASET_DIR, validation_split=0.2, subset="training",
        seed=123, image_size=IMG_SIZE, batch_size=BATCH_SIZE
    )
    val_ds = tf.keras.utils.image_dataset_from_directory(
        LOCAL_DATASET_DIR, validation_split=0.2, subset="validation",
        seed=123, image_size=IMG_SIZE, batch_size=BATCH_SIZE
    )
    validation_count = len(val_ds.file_paths)
    # Keras assigns class indices alphabetically (durian=0, not_durian=1);
    # infer.py relies on this order to read the sigmoid output correctly.
    print(f"Class order: {train_ds.class_names}")

    AUTOTUNE = tf.data.AUTOTUNE
    augment = tf.keras.Sequential([
        tf.keras.layers.RandomFlip("horizontal"),
        tf.keras.layers.RandomRotation(0.08),
        tf.keras.layers.RandomZoom(0.1),
        tf.keras.layers.RandomContrast(0.1),
    ])
    train_ds = train_ds.map(
        lambda x, y: (augment(x, training=True), y), num_parallel_calls=AUTOTUNE
    ).cache().prefetch(buffer_size=AUTOTUNE)
    val_ds = val_ds.cache().prefetch(buffer_size=AUTOTUNE)

    base_model = tf.keras.applications.MobileNetV2(
        input_shape=(128, 128, 3), include_top=False, weights='imagenet'
    )
    base_model.trainable = False

    model = tf.keras.Sequential([
        tf.keras.layers.Rescaling(1./127.5, offset=-1),
        base_model,
        tf.keras.layers.GlobalAveragePooling2D(),
        tf.keras.layers.Dropout(0.2),
        tf.keras.layers.Dense(1, activation='sigmoid')
    ])

    model.compile(optimizer=tf.keras.optimizers.Adam(learning_rate=0.0001),
                  loss='binary_crossentropy', metrics=['accuracy'])

    update_db("training", "Learning from the photos (step 1 of 2)…", 40)
    early_stop = tf.keras.callbacks.EarlyStopping(
        monitor="val_accuracy", patience=5, restore_best_weights=True
    )
    model.fit(
        train_ds, validation_data=val_ds, epochs=EPOCHS, callbacks=[early_stop]
    )

    # Stage 2: unfreeze the top of MobileNetV2 and fine-tune at a lower
    # learning rate. This adapts the pretrained features to durians
    # specifically instead of relying only on the new classifier head.
    update_db("training", "Fine-tuning (step 2 of 2)…", 65)
    base_model.trainable = True
    for layer in base_model.layers[:-30]:
        layer.trainable = False
    model.compile(optimizer=tf.keras.optimizers.Adam(learning_rate=1e-5),
                  loss='binary_crossentropy', metrics=['accuracy'])
    model.fit(
        train_ds, validation_data=val_ds, epochs=EPOCHS, callbacks=[early_stop]
    )

    # Re-evaluate the model that will actually be exported. EarlyStopping with
    # restore_best_weights=True can roll the model back to an earlier epoch,
    # so the last value in `history` does not necessarily match the deployed
    # weights. Evaluating here guarantees the reported accuracy is the real,
    # current performance of the exact model being shipped.
    _, eval_accuracy = model.evaluate(val_ds, verbose=0)
    final_accuracy = eval_accuracy * 100
    print(f"Final Accuracy (deployed model, re-evaluated): {final_accuracy:.2f}%")
    if final_accuracy < MIN_DEPLOY_ACCURACY:
        raise ValueError(
            f"The new AI scored {final_accuracy:.1f}%, below the {MIN_DEPLOY_ACCURACY:.0f}% needed, "
            "so the current AI is still in use. Add more varied photos and try again."
        )
    update_db("training", f"Learning done ({final_accuracy:.1f}%). Saving the new AI…", 85)

    converter = tf.lite.TFLiteConverter.from_keras_model(model)
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
    tflite_model = converter.convert()

    local_model_path = "/tmp/model_updated.tflite"
    with open(local_model_path, 'wb') as f:
        f.write(tflite_model)

    # Check the exported file loads and gives one probability before publishing.
    check = tf.lite.Interpreter(model_path=local_model_path)
    check.allocate_tensors()
    check.set_tensor(
        check.get_input_details()[0]["index"],
        tf.zeros(check.get_input_details()[0]["shape"], dtype=tf.float32).numpy(),
    )
    check.invoke()
    probability = float(check.get_tensor(check.get_output_details()[0]["index"])[0][0])
    if not 0.0 <= probability <= 1.0:
        raise ValueError(f"Exported model output {probability} is not a probability.")

    # Each model gets its own file, so a published model is never overwritten
    # while the backend is downloading it, and older models stay available.
    version = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    model_object = f"models/model_{version}.tflite"
    with open(local_model_path, 'rb') as f:
        supabase.storage.from_("durian-dataset").upload(
            path=model_object, file=f, file_options={"upsert": "false"}
        )

    model_url = supabase.storage.from_("durian-dataset").get_public_url(model_object)
    mark_feedback_used(used_feedback_ids)
    update_db("completed", "Training finished. The new AI will be in use within about 10 minutes.", 100, model_url, final_accuracy)
    finish_run(
        status="completed",
        accuracy=round(final_accuracy, 2),
        durian_images=len(os.listdir(LOCAL_DURIAN_DIR)),
        not_durian_images=len(os.listdir(LOCAL_NOT_DURIAN_DIR)),
        validation_images=validation_count,
        model_version=version,
        model_url=model_url,
        message="Training finished.",
    )
    print("Done.")

except Exception as e:
    print(f"Error: {e}")
    friendly = str(e) if isinstance(e, ValueError) else "Training stopped because of a technical problem. Please try again later."
    update_db("failed", friendly, 0)
    finish_run(status="failed", message=friendly)
    exit(1) # Bagi tahu GitHub Actions yang proses ni gagal