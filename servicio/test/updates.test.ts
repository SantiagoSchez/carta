import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newer, UpdateChecker } from "../src/updates.js";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "carta-updates-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** GitHub con esas versiones publicadas, la última al final. */
function github(...versions: string[]) {
  return vi.fn(async (input: string | URL | Request) => {
    const path = String(input).split("/releases/")[1]!;
    const v = path === "latest" ? versions.at(-1) : versions.find((x) => path === `tags/v${x}`);
    if (!v) return new Response("{}", { status: 404 });
    return Response.json({ tag_name: `v${v}`, html_url: `https://example.com/v${v}`, published_at: "2026-01-02T00:00:00Z" });
  });
}

describe("newer", () => {
  it("compara por números, no por texto", () => {
    expect(newer("1.10.0", "1.9.3")).toBe(true);
    expect(newer("1.2", "1.2.0")).toBe(false);
    expect(newer("1.0.0", "2.0.0")).toBe(false);
  });
});

describe("UpdateChecker", () => {
  it("avisa de una versión más nueva y recuerda el aviso cerrado hasta la siguiente", async () => {
    const a = new UpdateChecker(dir, { version: "1.0.0", fetchFn: github("1.0.0", "1.1.0") });
    await a.check();
    expect(a.info).toMatchObject({ outdated: true, dismissed: false, latest: { version: "1.1.0" }, released: { date: "2026-01-02T00:00:00Z" } });
    a.dismiss("1.1.0");
    const b = new UpdateChecker(dir, { version: "1.0.0", fetchFn: github("1.0.0", "1.1.0", "1.2.0") });
    expect(b.info.dismissed).toBe(true);
    await b.check();
    expect(b.info).toMatchObject({ outdated: true, dismissed: false });
  });

  it("consulta una vez al día, y nunca si está desactivado", async () => {
    const fetchFn = github("1.0.0");
    const u = new UpdateChecker(dir, { version: "1.0.0", fetchFn });
    const now = Date.now();
    await u.checkIfDue(now);
    await u.checkIfDue(now + 3600_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await u.checkIfDue(now + 25 * 3600_000);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    await u.setEnabled(false);
    await u.checkIfDue(now + 99 * 3600_000);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("recién desplegada, espera a que salga su release", async () => {
    const releases = ["1.0.0"];
    const fetchFn = vi.fn((input: string | URL | Request) => github(...releases)(input));
    const u = new UpdateChecker(dir, { version: "1.1.0", fetchFn });
    const now = Date.now();
    await u.checkIfDue(now);
    expect(u.info).toMatchObject({ outdated: false, released: null });
    releases.push("1.1.0");
    await u.checkIfDue(now + 3 * 60_000);
    expect(u.info.released).not.toBeNull();
  });

  it("sin red, ni falla ni avisa", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const u = new UpdateChecker(dir, { version: "1.0.0", branch: "feat/x", fetchFn: vi.fn().mockRejectedValue(new Error("sin red")) });
    await u.checkIfDue();
    expect(u.info).toMatchObject({ outdated: false, latest: null, branch: "feat/x" });
  });
});
