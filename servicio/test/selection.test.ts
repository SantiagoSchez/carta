import { describe, expect, it, vi } from "vitest";
import type { ConversationSummary } from "../web/src/api.js";

vi.stubGlobal("addEventListener", () => undefined);
const { isPicked, nextAfter, rangeOf, toggled } = await import("../web/src/useSelection.js");

const row = (id: string, ...messages: string[]) => ({ id, messages: messages.map((m) => ({ id: m })) }) as unknown as ConversationSummary;
const list = ["a", "b", "c", "d"].map((id) => row(id));
const ids = (l: ConversationSummary[]) => l.map((c) => c.id);

describe("elegir varias conversaciones", () => {
  it("sigue elegida, y se puede quitar, cuando le llega otro correo y cambia de identificador", () => {
    const picked = toggled(new Set(), row("a1", "a1"));
    const now = row("a2", "a2", "a1");
    expect(isPicked(picked, now)).toBe(true);
    expect(isPicked(toggled(picked, now), now)).toBe(false);
  });

  it("con Mayús elige el tramo, en los dos sentidos, y solo una si no hay desde dónde", () => {
    expect(ids(rangeOf(list, "a", list[2]!))).toEqual(["a", "b", "c"]);
    expect(ids(rangeOf(list, "d", list[1]!))).toEqual(["b", "c", "d"]);
    expect(ids(rangeOf(list, null, list[1]!))).toEqual(["b"]);
    expect(ids(rangeOf(list, "ya-no-está", list[1]!))).toEqual(["b"]);
  });

  it("al quitar la abierta pasa a la siguiente que queda o, si no hay, a la anterior", () => {
    expect(nextAfter(list, 1, new Set(["b", "c"]))?.id).toBe("d");
    expect(nextAfter(list, 3, new Set(["c", "d"]))?.id).toBe("b");
    expect(nextAfter(list, 0, new Set(["a", "b", "c", "d"]))).toBeUndefined();
  });
});
