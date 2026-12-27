import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { log } from "@/server/log";

describe("structured logs never contain secrets", () => {
  const lines: string[] = [];
  beforeEach(() => {
    process.env.LOG_IN_TESTS = "1";
    vi.spyOn(console, "log").mockImplementation((s) => void lines.push(String(s)));
  });
  afterEach(() => {
    delete process.env.LOG_IN_TESTS;
    vi.restoreAllMocks();
    lines.length = 0;
  });

  it("redacts tokens, passwords, authorization headers, cookies and confirmation ids at any depth", () => {
    log("info", "request", {
      authorization: "Bearer tg_supersecret",
      password: "hunter2hunter2",
      token: "tg_abc",
      nested: { api_key: "sk-123", cookie: "tg_session=tg_zzz", confirmation_id: "cnf_secret", keep: "visible" },
      list: [{ accessToken: "tg_leak" }],
      userId: "usr_1",
    });
    const out = lines.join("\n");
    for (const secret of ["supersecret", "hunter2", "tg_abc", "sk-123", "tg_zzz", "cnf_secret", "tg_leak"]) expect(out).not.toContain(secret);
    expect(out).toContain("visible");
    expect(out).toContain("usr_1");
    expect(out).toContain("[redacted]");
  });

  it("respects LOG_LEVEL", () => {
    process.env.LOG_LEVEL = "error";
    log("info", "quiet");
    log("error", "loud");
    delete process.env.LOG_LEVEL;
    expect(lines.join("\n")).not.toContain("quiet");
  });
});
