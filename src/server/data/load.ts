import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parse as parseCsv } from "csv-parse/sync";
import type { Raw } from "./normalize";

export interface RawDataset {
  restaurants: Raw[];
  dishes: Raw[];
  /** "json" | "csv" | "jsonl" per file, for the allergen-empty semantics. */
  format: { restaurants: string; dishes: string };
  files: string[];
  fingerprint: string;
}

async function readRecords(file: string): Promise<{ rows: Raw[]; format: string }> {
  const text = await readFile(file, "utf8");
  const ext = path.extname(file).toLowerCase();
  if (ext === ".csv" || ext === ".tsv") {
    const rows = parseCsv(text, { columns: true, skip_empty_lines: true, trim: true, bom: true, delimiter: ext === ".tsv" ? "\t" : undefined, relax_column_count: true }) as Raw[];
    return { rows, format: "csv" };
  }
  if (ext === ".jsonl" || ext === ".ndjson") {
    return { rows: text.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as Raw), format: "jsonl" };
  }
  const data = JSON.parse(text.replace(/^\uFEFF/, "")) as unknown;
  return { rows: unwrap(data), format: "json" };
}

/** Accept a bare array, or an object wrapping the array under any key ({ restaurants: [...] }). */
function unwrap(data: unknown): Raw[] {
  if (Array.isArray(data)) return data as Raw[];
  if (data && typeof data === "object") {
    const arrays = Object.values(data as Raw).filter(Array.isArray) as Raw[][];
    if (arrays.length === 1) return arrays[0];
    const biggest = arrays.sort((a, b) => b.length - a.length)[0];
    if (biggest) return biggest;
  }
  throw new Error("Could not find an array of records in the file.");
}

const MENU_KEYS = ["menu", "dishes", "items", "menu_items", "menuItems"];

/** Find restaurants/dishes files in a directory (names matched loosely) and merge nested menus. */
export async function loadRawDataset(dir: string): Promise<RawDataset> {
  const entries = (await readdir(dir)).filter((f) => /\.(json|csv|tsv|jsonl|ndjson)$/i.test(f)).sort();
  const dishFile = entries.find((f) => /(dish|menu|item)/i.test(f) && !/restaurant_?list/i.test(f));
  const restFile = entries.find((f) => /restaurant/i.test(f) && f !== dishFile) ?? entries.find((f) => /rest|outlet|store|vendor/i.test(f) && f !== dishFile);
  if (!restFile) throw new Error(`No restaurants file found in ${dir} (looked for *restaurant*.json|csv). Files: ${entries.join(", ") || "none"}`);

  const rest = await readRecords(path.join(dir, restFile));
  let dishes: Raw[] = [];
  let dishFormat = "nested";
  const files = [restFile];
  if (dishFile) {
    const d = await readRecords(path.join(dir, dishFile));
    dishes = d.rows;
    dishFormat = d.format;
    files.push(dishFile);
  }
  // Nested menus: { id, name, menu: [{...}] }
  const restaurants = rest.rows.map((r) => {
    const nestedKey = MENU_KEYS.find((k) => Array.isArray(r[k]));
    if (!nestedKey) return r;
    const { [nestedKey]: nested, ...flat } = r;
    for (const dish of nested as Raw[]) dishes.push({ restaurant_id: r.id ?? r.restaurant_id ?? r.name, ...dish });
    return flat;
  });

  const h = createHash("sha256");
  for (const f of files) h.update(await readFile(path.join(dir, f)));
  return { restaurants, dishes, format: { restaurants: rest.format, dishes: dishFormat }, files, fingerprint: h.digest("hex") };
}

/** Does this directory contain something loadable as a dataset? */
export async function hasDataset(dir: string): Promise<boolean> {
  try {
    await loadRawDataset(dir);
    return true;
  } catch {
    return false;
  }
}
