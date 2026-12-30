import { beforeEach, describe, expect, it, vi } from "vitest";

// Un historial como el del navegador: go() no llega hasta más tarde, y avisa con popstate.
let entries: unknown[] = [];
let at = 0;
let onPop: () => void = () => {};
const back = (n = -1) =>
  setTimeout(() => {
    at += n;
    onPop();
  }, 5);
const idle = () => new Promise((r) => setTimeout(r, 40));

vi.stubGlobal("history", {
  get state() {
    return entries[at];
  },
  pushState: (s: unknown) => {
    entries = [...entries.slice(0, at + 1), s];
    at++;
  },
  go: back,
});
vi.stubGlobal("addEventListener", (_: string, f: () => void) => (onPop = f));

const load = async () => {
  vi.resetModules();
  const m = await import("../web/src/modals.js");
  m.watchModals();
  return m;
};

describe("«atrás» con un modal abierto", () => {
  beforeEach(() => {
    entries = [{ d: 0 }, { d: 1 }];
    at = 1;
  });

  it("cierra el modal y deja la pantalla de debajo", async () => {
    const { openModal } = await load();
    const close = vi.fn();
    openModal(close);
    await idle();
    expect(entries[at]).toEqual({ d: 1, modal: 1 });
    back();
    await idle();
    expect(close).toHaveBeenCalledTimes(1);
    expect([at, entries[at]]).toEqual([1, { d: 1 }]);
  });

  it("al cerrarlo con un botón, quita su entrada", async () => {
    const { openModal } = await load();
    const close = vi.fn();
    const closed = openModal(close);
    await idle();
    closed();
    await idle();
    expect(close).not.toHaveBeenCalled();
    expect(at).toBe(1);
  });

  it("con dos, cierra solo el de encima", async () => {
    const { openModal } = await load();
    const [below, above] = [vi.fn(), vi.fn()];
    openModal(below);
    openModal(above);
    await idle();
    back();
    await idle();
    expect(above).toHaveBeenCalledTimes(1);
    expect(below).not.toHaveBeenCalled();
    expect(entries[at]).toEqual({ d: 1, modal: 1 });
  });

  it("si uno se cierra y se abre otro a la vez, «atrás» cierra el nuevo", async () => {
    const { openModal } = await load();
    const closed = openModal(() => {});
    await idle();
    closed();
    const next = vi.fn();
    openModal(next);
    await idle();
    expect(at).toBe(2);
    back();
    await idle();
    expect(next).toHaveBeenCalledTimes(1);
    expect(at).toBe(1);
  });

  it("al recargar con un modal abierto, quita la entrada que sobra", async () => {
    entries.push({ d: 1, modal: 1 });
    at = 2;
    await load();
    await idle();
    expect(at).toBe(1);
  });
});
