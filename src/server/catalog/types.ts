import type { DishFacts } from "../safety/types";

export interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  area: string | null;
  cuisines: string[];
  rating: number | null;
  price_band: number | null;
  description: string | null;
  lat: number | null;
  lng: number | null;
  distance_km: number | null;
  is_open: boolean | null;
  opens_at: string | null;
  closes_at: string | null;
  avg_prep_minutes: number | null;
}

export interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  description: string | null;
  category: string | null;
  price_paise: number;
  veg_type: "veg" | "egg" | "nonveg" | null;
  is_veg: boolean | null;
  is_egg: boolean | null;
  is_jain: boolean | null;
  spice_level: number | null;
  allergens: string[] | null;
  prep_minutes: number;
  rating: number | null;
  is_available: boolean;
}

export const RESTAURANT_COLS =
  "id, name, city, area, cuisines, rating, price_band, description, lat, lng, distance_km, is_open, opens_at, closes_at, avg_prep_minutes";
export const DISH_COLS =
  "id, restaurant_id, name, description, category, price_paise, veg_type, is_veg, is_egg, is_jain, spice_level, allergens, prep_minutes, rating, is_available";

export function dishFacts(d: DishRow): DishFacts {
  return {
    id: d.id,
    name: d.name,
    description: d.description,
    category: d.category,
    isVeg: d.is_veg,
    isEgg: d.is_egg,
    isJain: d.is_jain,
    allergens: d.allergens,
    isAvailable: d.is_available,
  };
}

export const rupees = (paise: number): number => Math.round(paise) / 100;
