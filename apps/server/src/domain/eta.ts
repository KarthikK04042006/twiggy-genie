import { TRAVEL_SPEED_KMH } from "@twiggy/shared";

const EARTH_RADIUS_KM = 6371.0088;

function degreesToRadians(value: number): number {
  return (value * Math.PI) / 180;
}

export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const deltaLat = degreesToRadians(lat2 - lat1);
  const deltaLng = degreesToRadians(lng2 - lng1);
  const firstLat = degreesToRadians(lat1);
  const secondLat = degreesToRadians(lat2);
  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(firstLat) * Math.cos(secondLat) * Math.sin(deltaLng / 2) ** 2;
  const clamped = Math.min(1, Math.max(0, a));
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(clamped));
}

export function travelMinutes(
  distanceKm: number,
  speedKmh = TRAVEL_SPEED_KMH,
): number {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new RangeError("distanceKm must be a nonnegative number");
  }
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) {
    throw new RangeError("speedKmh must be positive");
  }
  return (distanceKm / speedKmh) * 60;
}

export function deliveryEtaMinutes(
  prepMinutes: number,
  distanceKm: number,
  speedKmh = TRAVEL_SPEED_KMH,
): number {
  if (!Number.isFinite(prepMinutes) || prepMinutes < 0) {
    throw new RangeError("prepMinutes must be a nonnegative number");
  }
  return Math.ceil(prepMinutes + travelMinutes(distanceKm, speedKmh));
}

export function etaBetweenPoints(
  prepMinutes: number,
  restaurant: { lat: number; lng: number },
  destination: { lat: number; lng: number },
  speedKmh = TRAVEL_SPEED_KMH,
): number {
  const distanceKm = haversineDistanceKm(
    restaurant.lat,
    restaurant.lng,
    destination.lat,
    destination.lng,
  );
  return deliveryEtaMinutes(prepMinutes, distanceKm, speedKmh);
}
