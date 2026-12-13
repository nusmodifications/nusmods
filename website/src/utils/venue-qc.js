const { haversineMeters } = require('./geo.js');
const { getBuildingLocation, getBuildingPrefix } = require('./venueCode.js');

// A pin further than this from the building centroid is suspicious enough to
// flag for maintainers; a pin within this distance is confirmed as plausible.
const QC_WARN_DISTANCE_M = 250;
const QC_CONFIRM_DISTANCE_M = 150;

const osmLink = (latitude, longitude) =>
  `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=19/${latitude}/${longitude}`;

/**
 * Returns a quality-control note comparing a proposed pin against the
 * centroid of the venue's building (see #4551), or null when the building is
 * unknown or the pin is neither suspiciously far nor plausibly close.
 * @param {string} venue
 * @param {number} latitude
 * @param {number} longitude
 * @returns {string|null}
 */
function buildQcNote(venue, latitude, longitude) {
  const building = getBuildingLocation(venue);
  const prefix = getBuildingPrefix(venue);
  if (!building || prefix === null) {
    return null;
  }

  const distance = haversineMeters({ latitude, longitude }, building);
  const rounded = Math.round(distance / 10) * 10;

  if (distance > QC_WARN_DISTANCE_M) {
    return [
      '**Quality check:** ',
      `⚠️ The proposed location is about ${rounded} m from the centroid of building ${prefix}, `,
      `which may indicate an incorrect pin. Expected location: ${osmLink(building.latitude, building.longitude)}`,
    ].join('');
  }

  if (distance <= QC_CONFIRM_DISTANCE_M) {
    return `**Quality check:** The proposed location is about ${rounded} m from the centroid of building ${prefix}.`;
  }

  return null;
}

module.exports = { buildQcNote };
