import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/server/db";
import { createEvalUser, login, signup } from "@/server/auth/service";
import { getProfile } from "@/server/auth/profile";
import { resolveToken, revokeToken } from "@/server/auth/tokens";
import { setClock } from "@/server/clock";
import { sha256Hex } from "@/server/ids";
import { makeTestEnv } from "../helpers/db";

let db: Db;
beforeAll(async () => {
  ({ db } = await makeTestEnv({ seed: false }));
});
afterAll(async () => db.close());
afterEach(() => setClock(null));

describe("signup / login", () => {
  const body = { email: "Anand@Example.com", password: "correct horse battery", diet: "veg", allergens: ["Peanuts"], city: "Bengaluru", budget: 400, address: "12 MG Road" };

  it("creates an account with a profile and a working session token", async () => {
    const s = await signup(db, body);
    expect(s.user.email).toBe("anand@example.com");
    expect(s.profile).toMatchObject({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru", defaultBudget: 400, address: "12 MG Road" });
    expect(await resolveToken(db, s.token)).toEqual({ userId: s.user.id, kind: "session" });
  });

  it("never stores the password or the token in plain text", async () => {
    const s = await signup(db, { ...body, email: "hash@example.com" });
    const u = await db.query<{ password_hash: string }>("select password_hash from users where id = $1", [s.user.id]);
    expect(u.rows[0].password_hash.startsWith("scrypt$")).toBe(true);
    expect(u.rows[0].password_hash).not.toContain(body.password);
    const t = await db.query("select token_hash from auth_tokens where user_id = $1", [s.user.id]);
    expect(t.rows[0]).toEqual({ token_hash: sha256Hex(s.token) });
    const all = JSON.stringify((await db.query("select * from auth_tokens")).rows);
    expect(all).not.toContain(s.token);
  });

  it("rejects duplicate emails, bad emails and short passwords", async () => {
    await expect(signup(db, body)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(signup(db, { ...body, email: "nope" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(signup(db, { ...body, email: "x@y.io", password: "short" })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("logs in with the right password and gives the same generic error for every failure", async () => {
    const ok = await login(db, { email: "ANAND@example.com", password: body.password });
    expect(ok.user.id).toBeTruthy();
    const wrongPw = await login(db, { email: "anand@example.com", password: "wrong-password" }).catch((e) => e);
    const noUser = await login(db, { email: "ghost@example.com", password: "whatever-1234" }).catch((e) => e);
    expect(wrongPw.message).toBe(noUser.message);
    expect(wrongPw.code).toBe("UNAUTHENTICATED");
  });

  it("locks the account after repeated failures", async () => {
    await signup(db, { ...body, email: "lock@example.com" });
    for (let i = 0; i < 5; i++) await login(db, { email: "lock@example.com", password: "bad-password-1" }).catch(() => undefined);
    await expect(login(db, { email: "lock@example.com", password: body.password })).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });
});

describe("tokens", () => {
  it("expires and can be revoked", async () => {
    const s = await signup(db, { email: "tok@example.com", password: "a-long-password" });
    expect(await resolveToken(db, s.token)).not.toBeNull();
    await revokeToken(db, s.token);
    expect(await resolveToken(db, s.token)).toBeNull();
    const s2 = await signup(db, { email: "tok2@example.com", password: "a-long-password" });
    setClock(() => new Date(Date.now() + 31 * 86_400_000));
    expect(await resolveToken(db, s2.token)).toBeNull();
  });
  it("rejects malformed tokens without touching the database", async () => {
    for (const t of ["", "abc", "Bearer x", "tg_", "x".repeat(500), "tg_" + "A".repeat(43)]) expect(await resolveToken(db, t)).toBeNull();
  });
});

describe("POST /api/eval/token contract (service level)", () => {
  it("creates a FRESH user from the flat profile in the brief and returns a usable token", async () => {
    const a = await createEvalUser(db, { diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 500 });
    const b = await createEvalUser(db, { diet: "jain", allergens: [], city: "Mumbai", budget: 300 });
    expect(a.userId).not.toBe(b.userId);
    expect(a.token).not.toBe(b.token);
    expect(await resolveToken(db, a.token)).toEqual({ userId: a.userId, kind: "eval" });
    expect(await getProfile(db, a.userId)).toMatchObject({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru", defaultBudget: 500 });
    expect(await getProfile(db, b.userId)).toMatchObject({ diet: "jain", allergens: [], city: "Mumbai", defaultBudget: 300 });
    const flags = await db.query<{ is_eval: boolean; email: string | null }>("select is_eval, email from users where id = $1", [a.userId]);
    expect(flags.rows[0]).toEqual({ is_eval: true, email: null });
  });

  it("supports all four diets and tolerates nested / aliased shapes", async () => {
    for (const diet of ["veg", "jain", "eggetarian", "nonveg"]) {
      const u = await createEvalUser(db, { diet, allergens: [], city: "Pune", budget: 100 });
      expect((await getProfile(db, u.userId)).diet).toBe(diet);
    }
    const nested = await createEvalUser(db, { profile: { diet: "Vegetarian", allergies: "peanuts, sesame", city: "Delhi", default_budget: "₹750" } });
    expect(await getProfile(db, nested.userId)).toMatchObject({ diet: "veg", allergens: ["peanuts", "sesame"], city: "Delhi", defaultBudget: 750 });
    const spelled = await createEvalUser(db, { diet: "non-veg" });
    expect((await getProfile(db, spelled.userId)).diet).toBe("nonveg");
  });

  it("does not choke on a partial profile (missing fields get safe defaults)", async () => {
    const u = await createEvalUser(db, {});
    expect(await getProfile(db, u.userId)).toMatchObject({ diet: "nonveg", allergens: [], defaultBudget: 500 });
    const onlyDiet = await createEvalUser(db, { diet: "veg" });
    expect((await getProfile(db, onlyDiet.userId)).allergens).toEqual([]);
  });

  it("rejects nonsense instead of silently accepting it", async () => {
    await expect(createEvalUser(db, { diet: "keto" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(createEvalUser(db, { budget: -5 })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(createEvalUser(db, { allergens: 42 })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(createEvalUser(db, "veg" as never)).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
