import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPgliteDb, type Db } from "@/server/db";
import { migrate } from "@/server/db/migrate";
import { buildDevDataset } from "@/server/data/dev-dataset";
import { importDataset } from "@/server/data/import";
import { loadRawDataset } from "@/server/data/load";
import { parseAllergens, parseDietFlag, parseSpice, parseTime } from "@/server/data/normalize";

let db: Db;
beforeAll(async () => {
  db = await createPgliteDb();
  await migrate(db);
});
afterAll(async () => db.close());

describe("value parsers", () => {
  it("reads veg flags in every common spelling", () => {
    expect(parseDietFlag("Veg")).toEqual({ isVeg: true, isEgg: false });
    expect(parseDietFlag("Non-Veg")).toEqual({ isVeg: false, isEgg: false });
    expect(parseDietFlag("non_veg")).toEqual({ isVeg: false, isEgg: false });
    expect(parseDietFlag("Y")).toEqual({ isVeg: true, isEgg: false });
    expect(parseDietFlag("egg")).toEqual({ isVeg: false, isEgg: true });
    expect(parseDietFlag(false)).toEqual({ isVeg: false, isEgg: false });
    expect(parseDietFlag("Main Course")).toBeUndefined();
  });
  it("reads spice as numbers or words", () => {
    expect(parseSpice(3)).toBe(3);
    expect(parseSpice("4/5")).toBe(4); // "level/scale": the level wins, the scale is inferred from the data
    expect(parseSpice("Medium")).toBe(3);
    expect(parseSpice("extra hot")).toBe(5);
  });
  it("reads allergen lists and the 'none' spellings", () => {
    expect(parseAllergens("Peanuts|Milk")).toEqual(["peanuts", "milk"]);
    expect(parseAllergens(["Peanut", "peanuts"])).toEqual(["peanut"]);
    expect(parseAllergens("none")).toEqual([]);
    expect(parseAllergens("-")).toEqual([]);
  });
  it("reads clock times", () => {
    expect(parseTime("10:00 PM")).toBe("22:00");
    expect(parseTime("9am")).toBe("09:00");
    expect(parseTime("23:30:00")).toBe("23:30");
  });
});

describe("importing the synthetic catalogue", () => {
  it("imports exactly 120 restaurants and 3,000 dishes with nothing unmapped", async () => {
    const d = buildDevDataset();
    const report = await importDataset(db, { restaurants: d.restaurants as never[], dishes: d.dishes as never[], source: d.label });
    expect(report.restaurants).toEqual({ read: 120, imported: 120 });
    expect(report.dishes).toEqual({ read: 3000, imported: 3000 });
    expect(report.cities).toHaveLength(6);
    expect(report.unmapped).toEqual({ restaurants: [], dishes: [] });
    expect(report.issueCounts.DISH_ALLERGENS_UNVERIFIED).toBe(20);
    const n = await db.query<{ r: number; d: number }>("select (select count(*) from restaurants)::int r, (select count(*) from dishes)::int d");
    expect(n.rows[0]).toEqual({ r: 120, d: 3000 });
  });
  it("is idempotent and keeps ids stable across repeated imports", async () => {
    const d = buildDevDataset();
    const before = await db.query<{ id: string }>("select id from dishes order by id");
    await importDataset(db, { restaurants: d.restaurants as never[], dishes: d.dishes as never[], source: d.label });
    const after = await db.query<{ id: string }>("select id from dishes order by id");
    expect(after.rows).toEqual(before.rows);
    expect(after.rows).toHaveLength(3000);
  });
  it("keeps unknown allergen data as NULL (unverified), not as an empty list", async () => {
    const { rows } = await db.query<{ n: number }>("select count(*)::int n from dishes where allergens is null");
    expect(rows[0].n).toBe(20);
  });
  it("stores the dataset label so reports can never confuse fixtures with the real data", async () => {
    const { rows } = await db.query<{ value: { source: string; restaurants: number } }>("select value from dataset_meta where key = 'dataset'");
    expect(rows[0].value.source).toBe("synthetic-dev-fixture");
    expect(rows[0].value.restaurants).toBe(120);
  });
  it("supports a dry run that writes nothing", async () => {
    const fresh = await createPgliteDb();
    await migrate(fresh);
    const d = buildDevDataset();
    const r = await importDataset(fresh, { restaurants: d.restaurants as never[], dishes: d.dishes as never[], source: "x" }, { dryRun: true });
    expect(r.dryRun).toBe(true);
    expect((await fresh.query("select 1 from restaurants")).rowCount).toBe(0);
    await fresh.close();
  });
});

describe("a differently shaped dataset (CSV, odd headers, nested menus)", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "twiggy-data-"));
    await writeFile(
      path.join(dir, "Restaurants.csv"),
      [
        "Restaurant ID,Restaurant Name,City,Cuisine,Rating,Latitude,Longitude,Open Now,Opening Hours",
        'RX1,"Curry, Leaf",Bangalore,"South Indian;Breakfast",4.4,12.97,77.59,Yes,10 AM - 11 PM',
        "RX2,Night Owl,Mumbai,Chinese,4.0,19.07,72.87,No,6:00 PM - 2:00 AM",
      ].join("\n"),
    );
    await writeFile(
      path.join(dir, "Menu Items.csv"),
      [
        "Item ID,Restaurant,Item Name,Veg/Non-Veg,Jain Friendly,Spice,Allergens,Price (INR),Prep Time (min),Description",
        "I1,RX1,Masala Dosa,Veg,N,Medium,Gluten,₹120,12,Crisp crepe",
        "I2,RX1,Peanut Chutney Idli,Veg,Y,Mild,Peanuts|Gluten,90,8,",
        "I3,RX2,Chicken Noodles,Non-Veg,N,Hot,,220,15,",
        "I4,RX2,Ghost Dish,Veg,N,1,,not-a-price,5,",
        "I5,NOPE,Orphan,Veg,N,1,,100,5,",
      ].join("\n"),
    );
  });
  afterAll(async () => rm(dir, { recursive: true, force: true }));

  it("maps columns by alias, parses currency and times, and reports what it skipped", async () => {
    const raw = await loadRawDataset(dir);
    expect(raw.format).toEqual({ restaurants: "csv", dishes: "csv" });
    const local = await createPgliteDb();
    await migrate(local);
    const report = await importDataset(local, { restaurants: raw.restaurants, dishes: raw.dishes, source: "test", format: raw.format });
    expect(report.restaurants.imported).toBe(2);
    expect(report.dishes.imported).toBe(3);
    expect(report.issueCounts.DISH_BAD_PRICE).toBe(1);
    expect(report.issueCounts.DISH_UNKNOWN_RESTAURANT).toBe(1);
    expect(report.unmapped.dishes).toEqual([]);

    const { rows } = await local.query<any>("select * from dishes order by id");
    const dosa = rows.find((r: any) => r.id === "I1");
    expect(dosa).toMatchObject({ name: "Masala Dosa", price_paise: 12000, is_veg: true, is_jain: false, spice_level: 3, prep_minutes: 12 });
    expect(dosa.allergens).toEqual(["gluten"]);
    const idli = rows.find((r: any) => r.id === "I2");
    expect(idli.is_jain).toBe(true);
    expect(idli.allergens).toEqual(["peanuts", "gluten"]);
    // CSV cannot express null, so an empty allergens cell means "none"
    expect(rows.find((r: any) => r.id === "I3").allergens).toEqual([]);

    const rests = await local.query<any>("select * from restaurants order by id");
    expect(rests.rows[0]).toMatchObject({ id: "RX1", name: "Curry, Leaf", opens_at: "10:00", closes_at: "23:00", is_open: true });
    expect(rests.rows[1]).toMatchObject({ is_open: false, opens_at: "18:00", closes_at: "02:00" });
    await local.close();
  });
});

describe("official twiggy_genie_v1 JSON shape", () => {
  it("maps open_hours, price_band, and veg_type (veg/egg/nonveg) with nothing unmapped", async () => {
    const local = await createPgliteDb();
    await migrate(local);
    const report = await importDataset(local, {
      source: "test-v1",
      format: { restaurants: "json", dishes: "json" },
      restaurants: [
        {
          id: "R001", name: "Test Spot", city: "Bengaluru", cuisine: "South Indian",
          description: "Fresh food.", lat: 13.0, lng: 77.6, rating: 4.5,
          open_hours: "18:00-02:00", is_open: true, price_band: 2,
        },
      ],
      dishes: [
        { id: "D0001", restaurant_id: "R001", name: "Masala Dosa", veg_type: "veg", jain_friendly: false, spice_level: 4, allergens: [], price: 343, prep_minutes: 10, rating: 4.1 },
        { id: "D0002", restaurant_id: "R001", name: "Egg Roll", veg_type: "egg", jain_friendly: false, spice_level: 2, allergens: ["egg", "gluten"], price: 180, prep_minutes: 12, rating: 4.0 },
        { id: "D0003", restaurant_id: "R001", name: "Chicken Curry", veg_type: "nonveg", jain_friendly: false, spice_level: 3, allergens: [], price: 290, prep_minutes: 20, rating: 4.4 },
      ],
    });
    expect(report.unmapped).toEqual({ restaurants: [], dishes: [] });
    expect(report.issues.filter((i) => i.level === "error")).toEqual([]);
    const rest = (await local.query<any>("select opens_at, closes_at, price_band from restaurants where id = 'R001'")).rows[0];
    expect(rest).toEqual({ opens_at: "18:00", closes_at: "02:00", price_band: 2 });
    const dishes = (await local.query<any>("select id, veg_type, is_veg, is_egg from dishes order by id")).rows;
    expect(dishes).toEqual([
      { id: "D0001", veg_type: "veg", is_veg: true, is_egg: false },
      { id: "D0002", veg_type: "egg", is_veg: false, is_egg: true },
      { id: "D0003", veg_type: "nonveg", is_veg: false, is_egg: false },
    ]);
    await local.close();
  });
});
