import { useEffect, useRef, useState } from "react";
import { fetchDetectionImages } from "../services/detectionApi";
import {
  normalizeImages,
  savePhotos,
  savedPhotos,
} from "../services/offlineImages";
import { currentFarmerId } from "../services/offlineStore";

export default function DetectionImages({ event }) {
  const [result, setResult] = useState({
    images: [],
    loading: true,
    error: "",
  });
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState(0);
  const [broken, setBroken] = useState({});
  // Photos saved on this phone, used if the online copy fails to load.
  const [savedCopies, setSavedCopies] = useState({});
  const dialog = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setResult({ images: [], loading: true, error: "" });
      setSelected(0);
      try {
        // FIX: array kosong [] bukan "ada data". Hanya guna event.images
        // kalau ada isi, kalau tak fetch dari /api/detections/:id/images
        const hasInline =
          Array.isArray(event.images) && event.images.length > 0;
        const rows =
          !attempt && hasInline
            ? event.images
            : await fetchDetectionImages(event.id, {
                signal: controller.signal,
              });

        if (Array.isArray(rows) && rows.some((row) => row.image_error))
          throw new Error(
            "Image access is temporarily unavailable. Please retry.",
          );

        const farmerId = currentFarmerId();
        let images = normalizeImages(rows);
        const saved = await savedPhotos(farmerId, event.id, images);
        if (navigator.onLine === false) {
          // Offline: show only the photos saved on this phone.
          images = images
            .filter((image) => saved[image.sequence])
            .map((image) => ({ ...image, url: saved[image.sequence] }));
          if (!images.length && rows.length)
            throw new Error(
              "You’re offline. The photos for this detection weren’t saved on this phone. Open it once with internet to keep them.",
            );
        } else {
          // Online: keep a copy of every photo of a detection the farmer opens.
          savePhotos(farmerId, event.id, images).catch(() => {});
        }
        if (!controller.signal.aborted) {
          setSavedCopies(saved);
          setResult({ images, loading: false, error: "" });
        }
      } catch (error) {
        if (!controller.signal.aborted)
          setResult({ images: [], loading: false, error: error.message });
      }
    }
    load();
    return () => controller.abort();
  }, [event.id, event.images, attempt]);

  const shown = result.images[selected] || result.images[0];
  const image =
    shown && broken[shown.id] && savedCopies[shown.sequence]
      ? { ...shown, url: savedCopies[shown.sequence], fromSaved: true }
      : shown;
  const imageBroken = image && broken[image.id] && !image.fromSaved;

  return (
    <section className="d-image-viewer" aria-label="Detection images">
      <h3>Detection images</h3>
      {result.loading ? (
        <p role="status">Loading images…</p>
      ) : result.error ? (
        <div role="alert">
          <p>{result.error}</p>
          <button
            className="ui-button"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Retry images
          </button>
        </div>
      ) : !image ? (
        <div role="status">
          <p>
            Camera image unavailable. No usable image was supplied for this
            detection.
          </p>
          <button
            className="ui-button"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Retry images
          </button>
        </div>
      ) : (
        <>
          <figure>
            {imageBroken ? (
              <div className="ui-notice" role="status">
                <p>
                  This image could not be loaded. The image may be missing or
                  access may be unavailable.
                </p>
                <button
                  className="ui-button"
                  onClick={() => {
                    setBroken({});
                    setAttempt((value) => value + 1);
                  }}
                >
                  Retry image
                </button>
              </div>
            ) : (
              <img
                src={image.url}
                alt={`Capture ${image.sequence} for detection ${event.id}`}
                referrerPolicy="no-referrer"
                onError={() =>
                  setBroken((previous) => ({ ...previous, [image.id]: true }))
                }
              />
            )}
            <figcaption>
              Image {result.images.indexOf(image) + 1} of {result.images.length}
            </figcaption>
          </figure>
          <div className="d-image-actions">
            {result.images.map((item, index) => (
              <button
                className="ui-button"
                key={item.id}
                aria-pressed={image.id === item.id}
                onClick={() => setSelected(index)}
              >
                Image {index + 1}
              </button>
            ))}
            <button
              className="ui-button"
              disabled={imageBroken}
              onClick={() => dialog.current?.showModal()}
            >
              Enlarge image
            </button>
          </div>
          <dialog
            ref={dialog}
            className="d-image-dialog"
            aria-label="Enlarged detection image"
          >
            <form method="dialog">
              <button className="ui-button" autoFocus>
                Close image viewer
              </button>
            </form>
            <img
              src={image.url}
              alt={`Enlarged capture ${image.sequence} for detection ${event.id}`}
              referrerPolicy="no-referrer"
            />
          </dialog>
        </>
      )}
    </section>
  );
}
