/**
 * @typedef {object} GeoPoint
 * @property {number} latitude
 * @property {number} longitude
 */

const EARTH_RADIUS_M = 6371000;

/**
 * Great-circle distance between two points, in meters.
 * @param {GeoPoint} a
 * @param {GeoPoint} b
 * @returns {number}
 */
function haversineMeters(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

module.exports = { haversineMeters };
