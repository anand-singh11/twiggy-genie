import type { Queryable } from "../db";
import type { LatLng } from "./geo";
import { haversineKm } from "./geo";
import type { RestaurantRow } from "./types";

const CITY_ALIASES: Record<string, string> = {
  bangalore: "bengaluru",
  bengaluru: "bengaluru",
  "bengaluru urban": "bengaluru",
  bombay: "mumbai",
  mumbai: "mumbai",
  "navi mumbai": "mumbai",
  delhi: "delhi",
  "new delhi": "delhi",
  "delhi ncr": "delhi",
  ncr: "delhi",
  gurgaon: "gurugram",
  gurugram: "gurugram",
  noida: "noida",
  madras: "chennai",
  chennai: "chennai",
  calcutta: "kolkata",
  kolkata: "kolkata",
  poona: "pune",
  pune: "pune",
  hyderabad: "hyderabad",
  secunderabad: "hyderabad",
  baroda: "vadodara",
  vadodara: "vadodara",
};

/** Canonical comparison key so "Bangalore" matches "Bengaluru". */
export function cityKey(city: string | null | undefined): string {
  const k = (city ?? "").toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  return CITY_ALIASES[k] ?? k;
}

export interface UserLocation extends LatLng {
  source: "profile" | "city_centroid" | "default";
}

const centroidCache = new Map<string, { at: number; value: LatLng | null }>();

/** Average of the restaurant coordinates in a city: a reasonable stand-in for "somewhere in town". */
export async function cityCentroid(q: Queryable, city: string | null): Promise<LatLng | null> {
  if (!city) return null;
  const key = cityKey(city);
  const hit = centroidCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.value;
  const { rows } = await q.query<{ city: string; lat: number | null; lng: number | null }>(
    "select city, lat, lng from restaurants where lat is not null and lng is not null",
  );
  const pts = rows.filter((r) => cityKey(r.city) === key);
  const value = pts.length
    ? { lat: pts.reduce((s, r) => s + (r.lat as number), 0) / pts.length, lng: pts.reduce((s, r) => s + (r.lng as number), 0) / pts.length }
    : null;
  centroidCache.set(key, { at: Date.now(), value });
  return value;
}

export function clearLocationCache(): void {
  centroidCache.clear();
}

export async function resolveUserLocation(
  q: Queryable,
  profile: { lat: number | null; lng: number | null; city: string | null },
): Promise<UserLocation | null> {
  if (profile.lat !== null && profile.lng !== null) return { lat: profile.lat, lng: profile.lng, source: "profile" };
  const c = await cityCentroid(q, profile.city);
  return c ? { ...c, source: "city_centroid" } : null;
}

const DEFAULT_DISTANCE_KM = 3;

/**
 * Distance to a restaurant. A GPS fix in the profile is the most precise; otherwise a distance the
 * dataset itself supplies; otherwise the distance to the city centroid; otherwise a fixed default.
 */
export function distanceKmTo(r: RestaurantRow, user: UserLocation | null): number {
  if (user?.source === "profile" && r.lat !== null && r.lng !== null) return haversineKm(user, { lat: r.lat, lng: r.lng });
  if (r.distance_km !== null) return r.distance_km;
  if (user && r.lat !== null && r.lng !== null) return haversineKm(user, { lat: r.lat, lng: r.lng });
  return DEFAULT_DISTANCE_KM;
}
