import { describe, expect, it } from "vitest";
import type { ConversationSummary } from "../web/src/api.js";
import { PendingChanges, sortConversations } from "../web/src/held.js";

const conv = (id: string, ...children: string[]) => ({ id, messages: children.map((c) => ({ id: c })) }) as unknown as ConversationSummary;
const ids = (list: ConversationSummary[]) => list.map((c) => c.id);

describe("conversaciones apartadas de la lista", () => {
  it("no vuelve a salir al recargar mientras el servidor no ha terminado", () => {
    const held = new PendingChanges();
    held.hold(["a"]);
    expect(ids(held.apply([conv("a"), conv("b")], held.request()))).toEqual(["b"]);
    expect(ids(held.apply([conv("a"), conv("b")], held.request()))).toEqual(["b"]);
  });

  it("al terminar, descarta las respuestas pedidas antes y se fía de las pedidas después", () => {
    const held = new PendingChanges();
    const hold = held.hold(["a"]);
    const before = held.request();
    hold.done();
    expect(ids(held.apply([conv("a"), conv("b")], before))).toEqual(["b"]);
    expect(ids(held.apply([conv("a"), conv("b")], held.request()))).toEqual(["a", "b"]);
  });

  it("si falla o se deshace, puede volver a salir, y las demás siguen apartadas", () => {
    const held = new PendingChanges();
    const a = held.hold(["a"]);
    held.hold(["b"]);
    a.cancel();
    expect(ids(held.apply([conv("a"), conv("b")], held.request()))).toEqual(["a"]);
  });

  it("reconoce el hilo aunque lo encabece otro correo", () => {
    const held = new PendingChanges();
    held.hold(["a", "a1"]);
    expect(ids(held.apply([conv("nuevo", "nuevo", "a1"), conv("b")], held.request()))).toEqual(["b"]);
  });
});

describe("marcas cambiadas en la lista", () => {
  const row = (id: string, over: Partial<ConversationSummary> = {}) => ({ id, date: "2026-12-01T10:00:00.000Z", returnedAt: null, from: null, subject: id, unread: true, flagged: false, pinned: false, ...over }) as unknown as ConversationSummary;

  it("una recarga no deshace el cambio hasta que el servidor termina", () => {
    const p = new PendingChanges();
    const flag = p.change(["a"], "a", { flagged: true });
    const before = p.request();
    expect(p.apply([row("a"), row("b")], before).map((c) => c.flagged)).toEqual([true, false]);
    flag.done();
    expect(p.apply([row("a")], before)[0]!.flagged).toBe(true);
    expect(p.apply([row("a")], p.request())[0]!.flagged).toBe(false);
  });

  it("el último cambio manda, y el fallo del anterior no lo deshace", () => {
    const p = new PendingChanges();
    const first = p.change(["a"], "a", { flagged: true });
    p.change(["a"], "a", { unread: false });
    p.change(["a"], "a", { flagged: false });
    expect(first.cancel()).toEqual({});
    expect(p.apply([row("a", { flagged: true })], p.request())[0]).toMatchObject({ flagged: false, unread: false });
  });

  it("al fijar, sube a su sitio según el orden de la lista", () => {
    const at = (d: number) => `2026-12-0${d}T10:00:00.000Z`;
    const list = [row("p", { pinned: true, date: at(2) }), row("d5", { date: at(5) }), row("d4", { date: at(4), pinned: true }), row("vuelta", { date: at(1), returnedAt: at(6) })];
    expect(ids(sortConversations(list, "date", true))).toEqual(["d4", "p", "vuelta", "d5"]);
    expect(ids(sortConversations(list, "date", false))).toEqual(["p", "d4", "d5", "vuelta"]);
    expect(ids(sortConversations(list, "subject", false))).toEqual(["d4", "p", "d5", "vuelta"]);
  });
});
