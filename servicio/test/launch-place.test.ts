import { describe, expect, it } from "vitest";
import { chooseRow, folderNotes, folderRows, loadNote, machineLabel, NO_CHOICE, placeOn, rememberedRow, savedChoice, TEMP_KEY, type TwbHost } from "../web/src/launchPlace.js";

type Folder = TwbHost["folders"][number];
const inside = (path: string, ...children: string[]): Folder => ({ name: path.split("/").pop()!, path, subfolders: true, missing: false, children });
const alone = (path: string, missing = false): Folder => ({ name: path.split("/").pop()!, path, subfolders: false, missing, children: [] });
const host = (id: string, folders: Folder[], more: Partial<TwbHost> = {}): TwbHost => ({ id, name: id, status: "ok", folders, ...more });

const linux = host("linux-box", [inside("/home/dev/projects", "api", "shop")], { running: 3, limit: 10 });
const mac = host("mac", [inside("/Users/dev/projects", "blog", "shop")], { running: 2, limit: 4 });
const row = (hosts: TwbHost[], name: string) => folderRows(hosts, true).find((r) => r.name === name)!;
const pick = (hosts: TwbHost[], name: string) => chooseRow(row(hosts, name), NO_CHOICE, hosts).host;

describe("abrir en twb: las carpetas", () => {
  it("las del mismo nombre salen una vez, con la máquina que la tiene o cuántas", () => {
    expect(folderRows([linux, mac], true).map((r) => [r.group, r.label])).toEqual([
      [undefined, "Carpeta temporal"],
      ["projects", "api · linux-box"],
      ["projects", "blog · mac"],
      ["projects", "shop · 2 máquinas"],
    ]);
    expect(placeOn(row([linux, mac], "shop"), "mac")).toMatchObject({ path: "/Users/dev/projects/shop", target: { folder: "/Users/dev/projects", sub: "shop" } });
  });

  it("también si una máquina la guarda en otro sitio", () => {
    const rows = folderRows([linux, host("mac", [alone("/Users/dev/Shop")])], false);
    expect(rows.filter((r) => r.name.toLowerCase() === "shop").map((r) => r.places.map((p) => p.path))).toEqual([["/home/dev/projects/shop", "/Users/dev/Shop"]]);
  });

  it("dos de una misma máquina quedan separadas, y con una sola máquina no se nombra", () => {
    const rows = folderRows([host("linux-box", [inside("/a/projects", "shop"), inside("/a/old", "shop")])], false);
    expect(rows.map((r) => [r.group, r.label])).toEqual([["projects", "shop"], ["old", "shop"]]);
    const twins = folderRows([host("linux-box", [alone("/a/shop"), alone("/b/shop")])], false);
    expect(twins.map((r) => r.label)).toEqual(["shop · /a/shop", "shop · /b/shop"]);
  });

  it("sin las que ya no están en el disco ni las de máquinas sin conexión; la temporal, solo si twb la admite", () => {
    const rows = folderRows([host("linux-box", [alone("/a/shop", true), alone("/a/api")]), { ...mac, status: "offline" }], false);
    expect(rows.map((r) => r.name)).toEqual(["api"]);
    expect(row([linux, { ...mac, status: "offline" }], "Carpeta temporal").places.map((p) => p.host)).toEqual(["linux-box"]);
  });

  it("dice qué máquinas faltan y por qué", () => {
    expect(folderNotes([linux, { ...mac, status: "offline" }])).toEqual(["No se listan las carpetas de mac porque no está conectada."]);
    expect(folderNotes([linux, host("mac", [], { foldersError: "tarda demasiado" })])).toEqual(["No se han podido leer las carpetas de mac: tarda demasiado"]);
    expect(folderNotes([{ ...mac, status: "offline" }])).toEqual(["Ninguna máquina está conectada a twb ahora mismo."]);
    expect(folderNotes([host("mac", [])])).toEqual(["Ninguna máquina conectada tiene carpetas: añádelas en Ajustes › Carpetas de twb."]);
  });
});

describe("abrir en twb: la máquina", () => {
  it("propone la de menor proporción; a igualdad, menos tareas y después el orden de twb", () => {
    expect(pick([mac, linux], "shop")).toBe("linux-box");
    expect(pick([{ ...linux, running: 5 }, { ...mac, running: 2 }], "shop")).toBe("mac");
    expect(pick([{ ...linux, running: 0 }, { ...mac, running: 0 }], "shop")).toBe("linux-box");
  });

  it("sin carga va detrás; si ninguna la da, la primera; con límite 0, como llena", () => {
    expect(pick([{ ...linux, running: undefined, limit: undefined }, mac], "shop")).toBe("mac");
    expect(pick([{ ...linux, running: undefined, limit: undefined }, { ...mac, running: undefined, limit: undefined }], "shop")).toBe("linux-box");
    expect(pick([{ ...linux, running: 0, limit: 0 }, mac], "shop")).toBe("mac");
  });

  it("una llena se propone igual si es la única", () => {
    expect(pick([linux, { ...mac, running: 5 }], "blog")).toBe("mac");
  });

  it("la elegida a mano se mantiene mientras tenga la carpeta", () => {
    const hosts = [linux, mac];
    const byHand = { row: row(hosts, "shop").key, host: "mac", byHand: true };
    expect(chooseRow(row(hosts, "blog"), byHand, hosts)).toMatchObject({ host: "mac", byHand: true });
    expect(chooseRow(row(hosts, "api"), byHand, hosts)).toMatchObject({ host: "linux-box", byHand: false });
  });

  it("avisa al llegar al límite o pasarlo", () => {
    expect(loadNote({ running: 3, limit: 4 })).toEqual({ text: "3/4 en curso", full: false });
    expect(loadNote({ running: 4, limit: 4 })).toEqual({ text: "4/4 en curso · al límite", full: true });
    expect(loadNote({ running: 5, limit: 4 })).toEqual({ text: "5/4 en curso · por encima de su límite", full: true });
    const place = placeOn(row([mac], "shop"), "mac")!;
    expect(machineLabel(place, { running: 2, limit: 4 })).toBe("mac · 2/4 en curso");
    expect(machineLabel(place, undefined)).toBe("mac");
  });
});

describe("abrir en twb: lo recordado y lo guardado", () => {
  it("encuentra lo que guardó una versión anterior, también en otra máquina", () => {
    const old = { host: "linux-box", folder: "sub:/home/dev/projects\nshop" };
    expect(rememberedRow(folderRows([linux, mac], true), old)?.name).toBe("shop");
    expect(rememberedRow(folderRows([{ ...linux, status: "offline" }, mac], true), old)?.places.map((p) => p.host)).toEqual(["mac"]);
    expect(rememberedRow(folderRows([mac], true), { host: "linux-box", folder: "folder:/srv/blog" })?.name).toBe("blog");
    expect(rememberedRow(folderRows([mac], true), { host: "linux-box", folder: TEMP_KEY })?.key).toBe(TEMP_KEY);
    expect(rememberedRow(folderRows([mac], true), { host: "linux-box", folder: "sub:/home/dev/projects\napi" })).toBeUndefined();
    expect(rememberedRow(folderRows([mac], true), { host: "linux-box", folder: "" })).toBeUndefined();
  });

  it("un botón conserva su máquina y su carpeta aunque no esté, no la tenga o haya otra menos cargada", () => {
    const saved = { host: "mac", hostName: "mac", name: "shop", target: { folder: "/Users/dev/projects", sub: "shop" } };
    const shown = (hosts: TwbHost[]) => {
      const rows = folderRows(hosts, true, saved);
      const c = savedChoice(rows, saved);
      const place = placeOn(rows.find((r) => r.key === c.row), c.host)!;
      expect(place.target).toEqual(saved.target);
      return machineLabel(place, undefined);
    };
    expect(shown([linux, mac])).toBe("mac");
    expect(shown([])).toBe("mac (ya no está en twb)");
    expect(shown([linux, { ...mac, status: "offline" }])).toBe("mac (sin conexión)");
    expect(shown([linux, host("mac", [])])).toBe("mac (ya no tiene la carpeta)");
    expect(shown([linux, host("mac", [], { foldersError: "tarda demasiado" })])).toBe("mac");
  });

  it("un botón temporal conserva su máquina sin conexión", () => {
    const saved = { host: "mac", target: { temp: true as const } };
    const rows = folderRows([linux, { ...mac, status: "offline" }], true, saved);
    expect(savedChoice(rows, saved)).toEqual({ row: TEMP_KEY, host: "mac", byHand: true });
    expect(rows[0]!.places.map((p) => p.host)).toEqual(["linux-box", "mac"]);
  });
});
