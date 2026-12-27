import { afterEach, describe, expect, it } from "vitest";
import { etaMinutes, haversineKm, travelMinutes } from "@/server/catalog/geo";
import { isOpenNow, istMinuteOfDay, parseHHMM } from "@/server/catalog/hours";
import { cityKey, distanceKmTo } from "@/server/catalog/location";
import { priceLines } from "@/server/orders/pricing";
import type { RestaurantRow } from "@/server/catalog/types";

afterEach(() => {
  delete process.env.OPEN_MODE;
  delete process.env.ETA_MIN_PER_KM;
  delete process.env.DELIVERY_FEE_RUPEES;
  delete process.env.TAX_PERCENT;
});

describe("ETA = prep time + distance-based travel time", () => {
  it("matches the documented worked example", () => {
    // 2.5 km at 3 min/km = 7.5 min travel; + 12 min prep = 19.5 -> rounds UP to 20
    expect(travelMinutes(2.5)).toBeCloseTo(7.5);
    expect(etaMinutes(12, 2.5)).toBe(20);
  });
  it("is not a constant: farther or slower kitchens take longer", () => {
    expect(etaMinutes(10, 1)).toBeLessThan(etaMinutes(10, 6));
    expect(etaMinutes(10, 3)).toBeLessThan(etaMinutes(25, 3));
  });
  it("never lets floating point dust add a spurious minute", () => {
    expect(etaMinutes(15, 5)).toBe(30);
    expect(etaMinutes(0.1 + 0.2, 0)).toBe(1);
  });
  it("is configurable", () => {
    process.env.ETA_MIN_PER_KM = "2";
    expect(etaMinutes(10, 5)).toBe(20);
  });
  it("computes great-circle distance", () => {
    const blr = { lat: 12.9716, lng: 77.5946 };
    const mum = { lat: 19.076, lng: 72.8777 };
    expect(haversineKm(blr, mum)).toBeGreaterThan(830);
    expect(haversineKm(blr, mum)).toBeLessThan(850);
    expect(haversineKm(blr, blr)).toBe(0);
  });
});

describe("opening hours", () => {
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 21, h - 5, m - 30)); // IST wall clock -> UTC
  it("converts to IST minute of day", () => {
    expect(istMinuteOfDay(at(12, 0))).toBe(12 * 60);
    expect(istMinuteOfDay(new Date("2026-12-21T18:30:00Z"))).toBe(0);
  });
  it("parses HH:MM", () => {
    expect(parseHHMM("09:05")).toBe(545);
    expect(parseHHMM("23:59:00")).toBe(1439);
    expect(parseHHMM("nope")).toBeNull();
  });
  it("handles ordinary and overnight windows", () => {
    const day = { is_open: null, opens_at: "10:00", closes_at: "22:00" };
    expect(isOpenNow(day, at(12))).toBe(true);
    expect(isOpenNow(day, at(23))).toBe(false);
    const night = { is_open: null, opens_at: "18:00", closes_at: "02:00" };
    expect(isOpenNow(night, at(23, 30))).toBe(true);
    expect(isOpenNow(night, at(1))).toBe(true);
    expect(isOpenNow(night, at(10))).toBe(false);
  });
  it("lets an explicit dataset flag win in auto mode", () => {
    expect(isOpenNow({ is_open: false, opens_at: "00:00", closes_at: "23:59" }, at(12))).toBe(false);
    expect(isOpenNow({ is_open: true, opens_at: "10:00", closes_at: "11:00" }, at(15))).toBe(true);
  });
  it("supports hours-first mode and defaults to open when nothing is known", () => {
    process.env.OPEN_MODE = "hours";
    expect(isOpenNow({ is_open: true, opens_at: "10:00", closes_at: "11:00" }, at(15))).toBe(false);
    delete process.env.OPEN_MODE;
    expect(isOpenNow({ is_open: null, opens_at: null, closes_at: null }, at(3))).toBe(true);
  });
});

describe("cities and distance", () => {
  it("matches common aliases", () => {
    expect(cityKey("Bangalore")).toBe(cityKey("Bengaluru"));
    expect(cityKey(" new  Delhi ")).toBe("delhi");
    expect(cityKey("Vadodara")).toBe(cityKey("Baroda"));
  });
  const r = { lat: 12.98, lng: 77.6, distance_km: null } as RestaurantRow;
  it("prefers a GPS fix, then a dataset distance, then the city centroid", () => {
    expect(distanceKmTo({ ...r, distance_km: 4.2 }, { lat: 12.97, lng: 77.59, source: "profile" })).toBeLessThan(3);
    expect(distanceKmTo({ ...r, distance_km: 4.2 }, { lat: 12.9, lng: 77.5, source: "city_centroid" })).toBe(4.2);
    expect(distanceKmTo(r, { lat: 12.97, lng: 77.59, source: "city_centroid" })).toBeGreaterThan(0);
    expect(distanceKmTo({ ...r, lat: null, lng: null }, null)).toBe(3);
  });
});

describe("pricing", () => {
  it("is the plain item total by default (the brief defines no fees)", () => {
    const p = priceLines([{ unitPricePaise: 22000, quantity: 2 }, { unitPricePaise: 5000, quantity: 1 }]);
    expect(p).toEqual({ subtotalPaise: 49000, deliveryFeePaise: 0, taxPaise: 0, discountPaise: 0, totalPaise: 49000 });
  });
  it("supports optional fee and tax", () => {
    process.env.DELIVERY_FEE_RUPEES = "30";
    process.env.TAX_PERCENT = "5";
    const p = priceLines([{ unitPricePaise: 20000, quantity: 2 }]);
    expect(p.deliveryFeePaise).toBe(3000);
    expect(p.taxPaise).toBe(2000);
    expect(p.totalPaise).toBe(45000);
    expect(priceLines([]).totalPaise).toBe(0);
  });
});
