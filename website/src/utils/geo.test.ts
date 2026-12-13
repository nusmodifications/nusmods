import { describe, expect, it } from 'vitest';

import { haversineMeters } from './geo';

describe('haversineMeters', () => {
  it('returns 0 for the same point', () => {
    const point = { latitude: 1.294826, longitude: 103.773973 };
    expect(haversineMeters(point, point)).toBe(0);
  });

  it('is symmetric', () => {
    const a = { latitude: 1.294826, longitude: 103.773973 };
    const b = { latitude: 1.304273, longitude: 103.772824 };
    expect(haversineMeters(a, b)).toBeCloseTo(haversineMeters(b, a), 6);
  });

  it('measures ~111.2 m per 0.001 degrees of latitude', () => {
    const a = { latitude: 1.294, longitude: 103.774 };
    const b = { latitude: 1.295, longitude: 103.774 };
    expect(haversineMeters(a, b)).toBeCloseTo(111.2, 0);
  });

  it('measures the expected distance between COM1 and the Science buildings', () => {
    // COM1 centroid vs S16 centroid, from building-locations.json
    const com1 = { latitude: 1.294826, longitude: 103.773973 };
    const s16 = { latitude: 1.296761, longitude: 103.780477 };
    expect(haversineMeters(com1, s16)).toBeCloseTo(758, -1);
  });
});
