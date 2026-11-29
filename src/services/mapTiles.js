// Map backgrounds shared by the orchard map and the node location picker.
// Satellite imagery is Esri World Imagery (free for light/testing use; check
// Esri's terms before commercial use). The street map is OpenStreetMap.
export const MAP_TILES = {
  satellite: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Imagery &copy; Esri",
  },
  map: {
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  },
};
export const MAP_MAX_ZOOM = 19;
