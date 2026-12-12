import buildingLocations from 'data/building-locations.json';

import { getBuildingLocation, getBuildingPrefix, getInitialVenueLocation } from './venueCode';

// Loose bounds covering the whole of Singapore, so stray pins are caught.
const SINGAPORE_BOUNDS = {
  minLat: 1.1,
  maxLat: 1.5,
  minLng: 103.5,
  maxLng: 104.1,
};

function isInSingapore(latitude: number, longitude: number): boolean {
  return (
    latitude >= SINGAPORE_BOUNDS.minLat &&
    latitude <= SINGAPORE_BOUNDS.maxLat &&
    longitude >= SINGAPORE_BOUNDS.minLng &&
    longitude <= SINGAPORE_BOUNDS.maxLng
  );
}

describe('getBuildingPrefix', () => {
  it('extracts the building prefix from a venue code', () => {
    expect(getBuildingPrefix('COM1-B108')).toBe('COM1');
    expect(getBuildingPrefix('E3-0601-02')).toBe('E3');
    expect(getBuildingPrefix('BIZ2-0111')).toBe('BIZ2');
  });

  it('normalizes the prefix to uppercase', () => {
    expect(getBuildingPrefix('com1-b108')).toBe('COM1');
  });

  it('returns null for codes that do not identify a building', () => {
    expect(getBuildingPrefix('LT17')).toBeNull();
    expect(getBuildingPrefix('LT7A')).toBeNull();
    expect(getBuildingPrefix('SR_LT19')).toBeNull();
  });

  it('returns null for malformed codes', () => {
    expect(getBuildingPrefix('')).toBeNull();
    expect(getBuildingPrefix('-B108')).toBeNull();
    expect(getBuildingPrefix('COM1-')).toBeNull();
  });
});

describe('getBuildingLocation', () => {
  it('returns the centroid for a known building', () => {
    const location = getBuildingLocation('COM1-B108');
    expect(location).not.toBeNull();
    expect(location).toEqual(buildingLocations.COM1);
    expect(isInSingapore(location!.latitude, location!.longitude)).toBe(true);
  });

  it('is case-insensitive', () => {
    expect(getBuildingLocation('biz2-0111')).toEqual(getBuildingLocation('BIZ2-0111'));
    expect(getBuildingLocation('biz2-0111')).not.toBeNull();
  });

  it('returns null for unknown buildings', () => {
    expect(getBuildingLocation('ZZZZ-01-01')).toBeNull();
  });

  it('returns null for codes without a building part', () => {
    expect(getBuildingLocation('LT17')).toBeNull();
  });

  it('returns null for excluded pseudo-buildings', () => {
    // "E-Hybrid_A" and friends are virtual rooms, not a building (see the
    // generator's EXCLUDED_BUILDINGS list).
    expect(getBuildingLocation('E-Hybrid_A')).toBeNull();
    expect(getBuildingLocation('E-LAB')).toBeNull();
  });
});

describe('getInitialVenueLocation', () => {
  it('prefers the existing location when it has coordinates', () => {
    const existing = {
      roomName: 'Seminar Room 1',
      location: { x: 103.774, y: 1.294 },
    };
    expect(getInitialVenueLocation('COM1-B108', existing)).toEqual([1.294, 103.774]);
  });

  it('falls back to the building centroid when the existing location has no coordinates', () => {
    const existing = { roomName: 'Seminar Room 1' };
    expect(getInitialVenueLocation('COM1-B108', existing)).toEqual([
      buildingLocations.COM1.latitude,
      buildingLocations.COM1.longitude,
    ]);
  });

  it('uses the building centroid when there is no existing location', () => {
    expect(getInitialVenueLocation('BIZ2-0111', null)).toEqual([
      buildingLocations.BIZ2.latitude,
      buildingLocations.BIZ2.longitude,
    ]);
    expect(getInitialVenueLocation('COM1-B108', undefined)).not.toBeNull();
  });

  it('returns null when nothing is known', () => {
    expect(getInitialVenueLocation('ZZZZ-01-01', null)).toBeNull();
    expect(getInitialVenueLocation('LT17', null)).toBeNull();
    expect(getInitialVenueLocation('LT17', undefined)).toBeNull();
  });
});

describe('building-locations.json', () => {
  it('only contains plausible Singapore coordinates', () => {
    for (const [building, location] of Object.entries(buildingLocations)) {
      expect(
        isInSingapore(location.latitude, location.longitude),
        `${building} has implausible coordinates`,
      ).toBe(true);
    }
  });

  it('excludes known pseudo-buildings', () => {
    expect(buildingLocations).not.toHaveProperty('E');
  });
});
