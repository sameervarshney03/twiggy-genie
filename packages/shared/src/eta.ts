export const EARTH_RADIUS_KM = 6371;
export const DEFAULT_DELIVERY_SPEED_KMPH = 20;

export const ETA_LOCATION_SOURCES = ["profile_coordinates", "city_centroid"] as const;
export type EtaLocationSource = (typeof ETA_LOCATION_SOURCES)[number];

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface EtaBreakdown {
  distanceKm: number;
  prepMinutes: number;
  travelMinutes: number;
  etaMinutes: number;
  locationSource: EtaLocationSource;
  isEstimated: boolean;
}

function assertValidCoordinates(point: GeoPoint, label: string): void {
  if (
    !Number.isFinite(point.lat) ||
    !Number.isFinite(point.lng) ||
    point.lat < -90 ||
    point.lat > 90 ||
    point.lng < -180 ||
    point.lng > 180
  ) {
    throw new Error(
      `Invalid ${label} coordinates: expected finite lat in [-90,90] and lng in [-180,180].`,
    );
  }
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Deterministic Haversine great-circle distance in kilometers (unrounded).
 * Clamps intermediate value `a` to [0, 1] to prevent floating-point NaN errors.
 */
export function haversineDistanceKm(origin: GeoPoint, destination: GeoPoint): number {
  assertValidCoordinates(origin, "origin");
  assertValidCoordinates(destination, "destination");

  const dLat = toRadians(destination.lat - origin.lat);
  const dLng = toRadians(destination.lng - origin.lng);
  const lat1 = toRadians(origin.lat);
  const lat2 = toRadians(destination.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const rawA = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const clampedA = Math.min(1, Math.max(0, rawA));
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));

  return EARTH_RADIUS_KM * c;
}

/**
 * Computes simulated travel time in whole minutes rounded up.
 * Rejects zero, negative, or non-finite delivery speeds.
 */
export function calculateTravelMinutes(
  distanceKm: number,
  deliverySpeedKmph: number = DEFAULT_DELIVERY_SPEED_KMPH,
): number {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new Error("Distance must be a finite nonnegative number.");
  }
  if (!Number.isFinite(deliverySpeedKmph) || deliverySpeedKmph <= 0) {
    throw new Error("Delivery speed must be a finite positive number (km/h).");
  }
  return Math.ceil((distanceKm / deliverySpeedKmph) * 60);
}

/**
 * Computes deterministic city centroid from official restaurant coordinates.
 */
export function computeCityCentroid(points: readonly GeoPoint[]): GeoPoint {
  if (points.length === 0) {
    throw new Error("Cannot compute city centroid from an empty coordinate list.");
  }
  let latSum = 0;
  let lngSum = 0;
  for (const pt of points) {
    assertValidCoordinates(pt, "centroid source");
    latSum += pt.lat;
    lngSum += pt.lng;
  }
  return {
    lat: Number((latSum / points.length).toFixed(6)),
    lng: Number((lngSum / points.length).toFixed(6)),
  };
}

/**
 * Computes structured ETA metadata using unrounded internal distance and rounding
 * only for presentation (`distanceKm` to 2 decimals).
 */
export function calculateDishEta(params: {
  restaurantCoords: GeoPoint;
  userCoords: GeoPoint;
  locationSource: EtaLocationSource;
  prepMinutes: number;
  deliverySpeedKmph?: number;
}): EtaBreakdown {
  if (!Number.isInteger(params.prepMinutes) || params.prepMinutes <= 0) {
    throw new Error("prepMinutes must be a positive integer.");
  }

  const exactDistanceKm = haversineDistanceKm(params.restaurantCoords, params.userCoords);
  const travelMinutes = calculateTravelMinutes(
    exactDistanceKm,
    params.deliverySpeedKmph ?? DEFAULT_DELIVERY_SPEED_KMPH,
  );
  const etaMinutes = params.prepMinutes + travelMinutes;

  return {
    distanceKm: Number(exactDistanceKm.toFixed(2)),
    prepMinutes: params.prepMinutes,
    travelMinutes,
    etaMinutes,
    locationSource: params.locationSource,
    isEstimated: true,
  };
}
