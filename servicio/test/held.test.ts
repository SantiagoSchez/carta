import { describe, expect, it } from "vitest";
import type { ConversationSummary } from "../web/src/api.js";
import { HeldConversations } from "../web/src/held.js";

const conv = (id: string, ...children: string[]) => ({ id, messages: children.map((c) => ({ id: c })) }) as unknown as ConversationSummary;
const ids = (list: ConversationSummary[]) => list.map((c) => c.id);

describe("conversaciones apartadas de la lista", () => {
  it("no vuelve a salir al recargar mientras el servidor no ha terminado", () => {
    const held = new HeldConversations();
    held.hold(["a"]);
    expect(ids(held.filter([conv("a"), conv("b")], held.request()))).toEqual(["b"]);
    expect(ids(held.filter([conv("a"), conv("b")], held.request()))).toEqual(["b"]);
  });

  it("al terminar, descarta las respuestas pedidas antes y se fía de las pedidas después", () => {
    const held = new HeldConversations();
    const hold = held.hold(["a"]);
    const before = held.request();
    hold.done();
    expect(ids(held.filter([conv("a"), conv("b")], before))).toEqual(["b"]);
    expect(ids(held.filter([conv("a"), conv("b")], held.request()))).toEqual(["a", "b"]);
  });

  it("si falla o se deshace, puede volver a salir, y las demás siguen apartadas", () => {
    const held = new HeldConversations();
    const a = held.hold(["a"]);
    held.hold(["b"]);
    a.cancel();
    expect(ids(held.filter([conv("a"), conv("b")], held.request()))).toEqual(["a"]);
  });

  it("reconoce el hilo aunque lo encabece otro correo", () => {
    const held = new HeldConversations();
    held.hold(["a", "a1"]);
    expect(ids(held.filter([conv("nuevo", "nuevo", "a1"), conv("b")], held.request()))).toEqual(["b"]);
  });
});
