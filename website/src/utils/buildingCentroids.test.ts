import { describe, expect, it } from 'vitest';

// The generator is a plain CommonJS script (website/scripts/), so it is
// imported here to keep its centroid maths under test.
import {
  computeBuildingCentroid,
  haversineMeters,
  median,
} from '../../scripts/generate-building-locations.js';

const point = (latOffset: number, lngOffset = 0) => ({
  latitude: 1.294826 + latOffset,
  longitude: 103.773973 + lngOffset,
});

describe('generate-building-locations median', () => {
  it('returns the middle value for an odd count', () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  it('averages the middle two values for an even count', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe('generate-building-locations haversineMeters', () => {
  it('returns 0 for the same point', () => {
    expect(haversineMeters(point(0), point(0))).toBe(0);
  });
});

describe('generate-building-locations computeBuildingCentroid', () => {
  it('rejects buildings with too few rooms', () => {
    expect(computeBuildingCentroid([])).toBeNull();
    expect(computeBuildingCentroid([point(0), point(0.0001)])).toBeNull();
  });

  it('computes the median centroid of consistent pins', () => {
    const centroid = computeBuildingCentroid([point(0), point(0.0001), point(-0.0001)]);
    expect(centroid).not.toBeNull();
    expect(centroid!.latitude).toBeCloseTo(1.294826, 6);
    expect(centroid!.longitude).toBeCloseTo(103.773973, 6);
  });

  it('trims outlier pins beyond the trim radius', () => {
    // Two consistent pins ~30 m apart plus one pin ~5 km away: the outlier
    // must not drag the centroid.
    const consistent = [point(0), point(0.0001)];
    const outlier = { latitude: 1.294826 + 0.045, longitude: 103.773973 };
    expect(haversineMeters(point(0), outlier)).toBeGreaterThan(4000);

    const centroid = computeBuildingCentroid([...consistent, outlier]);
    expect(centroid).not.toBeNull();
    // The remaining two pins are within 200 m of each other, so the centroid
    // stays near the consistent cluster.
    expect(haversineMeters(centroid!, point(0))).toBeLessThan(200);
  });

  it('rejects when fewer than two pins survive trimming', () => {
    // The median sits with the single consistent pin; the other two are on
    // opposite sides beyond the trim radius, leaving one inlier.
    const a = point(0);
    const b = { latitude: a.latitude + 0.005, longitude: a.longitude }; // ~550 m north
    const c = { latitude: a.latitude - 0.005, longitude: a.longitude }; // ~550 m south
    expect(computeBuildingCentroid([a, b, c])).toBeNull();
  });

  it('includes pins just inside the trim radius', () => {
    // 0.0017° ≈ 189 m from the median: inside the 200 m trim radius, and the
    // resulting spread stays under MAX_SPREAD_M.
    const centroid = computeBuildingCentroid([point(0), point(-0.0017), point(0.0017)]);
    expect(centroid).not.toBeNull();
    expect(centroid!.latitude).toBeCloseTo(1.294826, 6);
    expect(centroid!.longitude).toBeCloseTo(103.773973, 6);
  });
});
