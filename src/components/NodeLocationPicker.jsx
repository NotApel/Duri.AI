import { useEffect, useState } from "react";
import {
  MapContainer,
  TileLayer,
  CircleMarker,
  useMap,
  useMapEvents,
} from "react-leaflet";
import { Crosshair, Layers, X } from "lucide-react";
import "leaflet/dist/leaflet.css";

// Where to start the map when the node has no pin yet: another pinned node in
// the same plot, the plot's own position, else an overview of Malaysia.
const MALAYSIA = { center: [4.2, 102.0], zoom: 6 };
const GOOD_GPS_METRES = 30;

const tiles = {
  satellite: {
    label: "Satellite",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Imagery &copy; Esri",
  },
  map: {
    label: "Map",
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  },
};

function TapToPin({ onPick }) {
  useMapEvents({
    click(event) {
      onPick([event.latlng.lat, event.latlng.lng]);
    },
  });
  return null;
}

// Moves the map when the pin is set from outside the map (phone GPS).
function FollowPin({ pin, token }) {
  const map = useMap();
  useEffect(() => {
    if (pin && token) map.setView(pin, Math.max(map.getZoom(), 18));
    // Only when a new GPS fix arrives, not on every tap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  return null;
}

const round = (value) => Math.round(value * 1e6) / 1e6;

export default function NodeLocationPicker({ value, onChange, fallback }) {
  const [layer, setLayer] = useState("satellite");
  const [gps, setGps] = useState({ state: "idle", accuracy: null, token: 0 });
  const start = value
    ? { center: value, zoom: 18 }
    : fallback
      ? { center: fallback, zoom: 17 }
      : MALAYSIA;

  function pick(point) {
    onChange([round(point[0]), round(point[1])]);
  }

  function useMyLocation() {
    if (!("geolocation" in navigator)) {
      setGps({ state: "unsupported", accuracy: null, token: gps.token });
      return;
    }
    setGps((previous) => ({ ...previous, state: "finding" }));
    navigator.geolocation.getCurrentPosition(
      (position) => {
        pick([position.coords.latitude, position.coords.longitude]);
        setGps((previous) => ({
          state: "found",
          accuracy: Math.round(position.coords.accuracy),
          token: previous.token + 1,
        }));
      },
      (error) =>
        setGps((previous) => ({
          ...previous,
          state: error.code === error.PERMISSION_DENIED ? "denied" : "failed",
        })),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  }

  const gpsMessage = {
    finding: "Finding your location… Stand next to the node.",
    denied:
      "Location is blocked for this site. Allow location in your browser settings, or tap the map instead.",
    failed:
      "Couldn’t get your location. Move to an open spot and try again, or tap the map instead.",
    unsupported:
      "This browser can’t share your location. Tap the map to place the pin.",
    found:
      gps.accuracy !== null && gps.accuracy > GOOD_GPS_METRES
        ? `Pin placed from your phone, accurate to about ${gps.accuracy} m. That’s rough under trees, so drag the map and tap the exact spot if needed.`
        : `Pin placed from your phone (accurate to about ${gps.accuracy} m).`,
  }[gps.state];

  return (
    <div className="node-location">
      <div className="node-location-head">
        <span className="node-location-title">Node location</span>
        <span className="ui-muted">
          Stand at the node and tap <strong>Use my location</strong>, or tap
          the map where the node is.
        </span>
      </div>
      <div className="node-location-actions">
        <button
          type="button"
          className="ui-button primary"
          onClick={useMyLocation}
          disabled={gps.state === "finding"}
        >
          <Crosshair size={18} aria-hidden="true" />
          {gps.state === "finding" ? "Finding…" : "Use my location"}
        </button>
        <button
          type="button"
          className="ui-button"
          onClick={() => setLayer(layer === "satellite" ? "map" : "satellite")}
        >
          <Layers size={18} aria-hidden="true" />
          {layer === "satellite" ? "Show map" : "Show satellite"}
        </button>
        {value && (
          <button
            type="button"
            className="ui-button"
            onClick={() => onChange(null)}
          >
            <X size={18} aria-hidden="true" />
            Remove pin
          </button>
        )}
      </div>
      {gpsMessage && (
        <p
          className={
            gps.state === "denied" || gps.state === "failed"
              ? "ui-notice ui-error"
              : "ui-notice"
          }
          role="status"
        >
          {gpsMessage}
        </p>
      )}
      <div className="node-location-map">
        <MapContainer
          center={start.center}
          zoom={start.zoom}
          maxZoom={19}
          style={{ height: "100%", width: "100%" }}
          scrollWheelZoom={false}
        >
          <TileLayer
            key={layer}
            url={tiles[layer].url}
            attribution={tiles[layer].attribution}
            maxZoom={19}
          />
          <TapToPin onPick={pick} />
          <FollowPin pin={value} token={gps.token} />
          {value && (
            <CircleMarker
              center={value}
              radius={10}
              pathOptions={{
                color: "#ffffff",
                weight: 3,
                fillColor: "#37583a",
                fillOpacity: 1,
              }}
            />
          )}
        </MapContainer>
      </div>
      <p className="node-location-value" aria-live="polite">
        {value
          ? `Pinned at ${value[0].toFixed(6)}, ${value[1].toFixed(6)}`
          : "No pin yet. The node will show on the orchard map once it has a location."}
      </p>
    </div>
  );
}
