#!/usr/bin/env node

/**
 * Generates src/data/building-locations.json from the crowd-sourced pin data
 * in src/data/venues.json.
 *
 * Venues are grouped by their building prefix (the part of the venue code
 * before the first dash, eg. "COM1" in "COM1-B108"). For each building with
 * enough known rooms, we compute a robust centroid (median, with outlier pins
 * trimmed). The centroids are a review aid only — they back the quality-check
 * note that flags pins far from the expected building (see #4551) — and never
 * become submitted data. Buildings with too few rooms, or whose pins disagree
 * with each other, are left out.
 *
 * Run this after applying venue updates (scripts/apply-venue-updates.js) so
 * the centroids stay in sync with venues.json.
 *
 * Usage: node scripts/generate-building-locations.js
 */

const path = require('path');
const fs = require('fs');

const VENUES_PATH = path.join(__dirname, '../src/data/venues.json');
const OUTPUT_PATH = path.join(__dirname, '../src/data/building-locations.json');

// Buildings with fewer known rooms than this are too sparse to trust.
const MIN_ROOMS = 3;
// Pins further than this from the building median are treated as outliers.
const TRIM_RADIUS_M = 200;
// If the remaining pins still span more than this, the building is ambiguous.
const MAX_SPREAD_M = 250;

// Prefixes that look like building codes but aren't (eg. virtual/hybrid room
// codes). Excluded so they don't get a bogus centroid.
const EXCLUDED_BUILDINGS = new Set(['E']);

const EARTH_RADIUS_M = 6371000;

function haversineMeters(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function centroid(points) {
  return {
    latitude: median(points.map((point) => point.latitude)),
    longitude: median(points.map((point) => point.longitude)),
  };
}

function spreadMeters(points, center) {
  return Math.max(...points.map((point) => haversineMeters(point, center)));
}

/**
 * Computes the centroid of a building's known room pins, trimming outliers.
 * Returns null when there isn't enough consistent data to trust.
 */
function computeBuildingCentroid(points) {
  if (points.length < MIN_ROOMS) {
    return null;
  }

  const initial = centroid(points);
  const inliers = points.filter((point) => haversineMeters(point, initial) <= TRIM_RADIUS_M);
  if (inliers.length < 2) {
    return null;
  }

  const center = centroid(inliers);
  if (spreadMeters(inliers, center) > MAX_SPREAD_M) {
    return null;
  }

  return center;
}

function main() {
  const venues = require(VENUES_PATH);

  const byBuilding = {};
  for (const [venueCode, venue] of Object.entries(venues)) {
    const dashIndex = venueCode.indexOf('-');
    // Codes without a dash (eg. "LT17") do not identify a building reliably,
    // and codes ending in a dash (eg. "COM1-") are malformed — both are
    // skipped here and rejected by getBuildingPrefix, so the two stay in sync.
    if (dashIndex <= 0 || dashIndex === venueCode.length - 1 || !venue.location) {
      continue;
    }
    const building = venueCode.slice(0, dashIndex).toUpperCase();
    if (EXCLUDED_BUILDINGS.has(building)) {
      continue;
    }
    (byBuilding[building] = byBuilding[building] || []).push({
      latitude: venue.location.y,
      longitude: venue.location.x,
    });
  }

  const buildingLocations = {};
  const report = [];
  for (const building of Object.keys(byBuilding).sort()) {
    const points = byBuilding[building];
    const center = computeBuildingCentroid(points);
    if (!center) {
      report.push(`${building}: skipped (${points.length} rooms, too sparse or inconsistent)`);
      continue;
    }
    buildingLocations[building] = {
      latitude: +center.latitude.toFixed(6),
      longitude: +center.longitude.toFixed(6),
    };
    report.push(
      `${building}: ${points.length} rooms -> ${buildingLocations[building].latitude}, ${
        buildingLocations[building].longitude
      }`,
    );
  }

  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(buildingLocations, null, 2)}\n`);
  console.log(report.join('\n'));
}

module.exports = { computeBuildingCentroid, haversineMeters, median };

if (require.main === module) {
  main();
}
