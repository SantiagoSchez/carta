import { describe, expect, it } from "vitest";
import { actionPlace, keepFor, mailWorktreeName, notices, rememberedAction, rememberedFor } from "../web/src/twbTask.js";

describe("diálogo de twb: lo recordado", () => {
  it("lee lo que guardaba el diálogo anterior de Carta, también una carpeta temporal", () => {
    const old = JSON.stringify({
      places: { "mail:a": { host: "h1", folder: "sub:~/P\napp", name: "app", base: "dev" }, "mail:b": { host: "h1", folder: "temp", name: "Carpeta temporal" } },
      agents: { "h1\ttemp": "agy" },
      worktree: true,
      skipPermissions: false,
    });
    expect(rememberedFor(old, "a")).toEqual({ place: { host: "h1", folder: "sub:~/P\napp", name: "app", base: "dev" }, agents: { "h1\ttemp": "agy" }, worktree: true, skipPermissions: false });
    expect(rememberedFor(old, "b").place).toEqual({ host: "h1", folder: "", temp: true, name: "Carpeta temporal" });
    expect(rememberedFor(old, "c")).not.toHaveProperty("place");
  });

  it("guarda el sitio de cada cuenta sin tocar el de las demás, y devuelve igual lo que no conoce", () => {
    const one = keepFor(null, "a", { place: { host: "h1", folder: "folder:~/x" }, agents: {}, nuevo: { x: 1 } });
    const two = keepFor(one, "b", { place: { host: "h2", folder: "", temp: true }, agents: {}, nuevo: { x: 2 } });
    expect(rememberedFor(two, "a")).toEqual({ place: { host: "h1", folder: "folder:~/x" }, agents: {}, nuevo: { x: 2 } });
    expect(rememberedFor(two, "b").place).toEqual({ host: "h2", folder: "", temp: true });
  });

  it("algo ilegible es como nada", () => {
    for (const bad of [null, "", "{", "[]", "null", "3"]) expect(rememberedFor(bad, "a")).toEqual({});
  });
});

describe("diálogo de twb: el destino de un botón", () => {
  it("se guarda lo elegido y se vuelve a abrir en ello", () => {
    const sub = actionPlace({ host: "h1", hostName: "linux-box", target: { folder: "~/P", sub: "app" }, name: "app", agent: "copilot" });
    expect(sub).toEqual({ host: "h1", hostName: "linux-box", place: "app", folder: "~/P", sub: "app", agent: "copilot" });
    expect(rememberedAction(sub)).toEqual({ place: { host: "h1", folder: "sub:~/P\napp", name: "app" }, agents: { "h1\tsub:~/P\napp": "copilot" } });
    const temp = actionPlace({ host: "h1", hostName: "linux-box", target: { temp: true }, name: "Carpeta temporal", agent: "claude" });
    expect(temp).toEqual({ host: "h1", hostName: "linux-box", temp: true, agent: "claude" });
    expect(rememberedAction(temp)).toEqual({ place: { host: "h1", folder: "", temp: true }, agents: { "h1\ttemp": "claude" } });
  });

  it("uno antiguo sin agente deja que lo proponga la máquina", () => {
    expect(rememberedAction({ host: "h1", folder: "~/x" })).toEqual({ place: { host: "h1", folder: "folder:~/x" }, agents: {} });
  });
});

describe("diálogo de twb: textos", () => {
  it("cuenta dónde ha quedado la tarea", () => {
    expect(notices({ place: 2, task: {} }, "linux-box")).toEqual({ text: "En la cola de linux-box: puesto 2", error: false });
    expect(notices({ task: { error: "Sin sitio.", warnings: ["Ojo"] } }, "x")).toEqual({ text: "No se ha podido lanzar: Sin sitio. Te espera en el tablero. · Ojo", error: true });
    expect(notices({}, "x")).toEqual({ text: "Añadida a twb", error: false });
  });

  it("el worktree sale del asunto, sin acentos y dentro del límite", () => {
    expect(mailWorktreeName("Re: RV: Reunión del año")).toBe("feature/reunion-del-ano");
    expect(mailWorktreeName("¿?")).toBe("feature/tarea");
    expect(mailWorktreeName("palabra ".repeat(20)).length).toBeLessThanOrEqual(64);
  });
});
