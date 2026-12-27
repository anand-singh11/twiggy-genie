import { cfg } from "../config";

export interface LatLng {
  lat: number;
  lng: number;
}

const R_KM = 6371.0088;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Distance-based travel time. Default 3 min/km (≈20 km/h urban courier). Configurable. */
export function travelMinutes(distanceKm: number): number {
  return distanceKm * cfg.etaMinPerKm;
}

/**
 * Delivery ETA = preparation time + distance-based travel time, rounded UP so we
 * never promise faster than we computed. (Rounding first removes float dust such
 * as 30.000000000000004 which would otherwise become 31.)
 */
export function etaMinutes(prepMinutes: number, distanceKm: number): number {
  const raw = prepMinutes + travelMinutes(distanceKm) + cfg.etaBufferMin;
  return Math.ceil(Math.round(raw * 1e6) / 1e6);
}
