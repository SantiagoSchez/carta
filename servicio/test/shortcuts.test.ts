import { describe, expect, it } from "vitest";
import { comboLabel, comboOf, DEFAULT_SHORTCUTS, shortcutFor, shortcutProblem } from "../web/src/shortcuts.js";

const key = (k: string, over: Record<string, unknown> = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over });

describe("atajos de teclado", () => {
  it("reconoce la almohadilla de AltGr+3 en Linux, Windows y Mac", () => {
    const all = () => true;
    expect(shortcutFor(key("#", { getModifierState: (m: string) => m === "AltGraph" }), DEFAULT_SHORTCUTS, all)).toBe("trash");
    expect(shortcutFor(key("#", { ctrlKey: true, altKey: true }), DEFAULT_SHORTCUTS, all)).toBe("trash");
    expect(shortcutFor(key("#", { altKey: true }), DEFAULT_SHORTCUTS, all)).toBe("trash");
    // Y Mayús+3 en un teclado inglés.
    expect(shortcutFor(key("#", { shiftKey: true }), DEFAULT_SHORTCUTS, all)).toBe("trash");
  });

  it("no confunde un atajo con una combinación del navegador ni con Bloq Mayús", () => {
    const all = () => true;
    expect(shortcutFor(key("c", { ctrlKey: true }), DEFAULT_SHORTCUTS, all)).toBeNull();
    expect(shortcutFor(key("r", { metaKey: true }), DEFAULT_SHORTCUTS, all)).toBeNull();
    expect(shortcutFor(key("E"), DEFAULT_SHORTCUTS, all)).toBe("archive");
    expect(comboOf(key("E", { shiftKey: true }))).toBe("Mayús+e");
    expect(comboOf(key("Shift", { shiftKey: true }))).toBeNull();
    expect(comboOf(key("Dead"))).toBeNull();
  });

  it("Ctrl o Cmd con Intro envía, y solo donde se permite", () => {
    expect(shortcutFor(key("Enter", { ctrlKey: true }), DEFAULT_SHORTCUTS, (id) => id === "send")).toBe("send");
    expect(shortcutFor(key("Enter", { metaKey: true }), DEFAULT_SHORTCUTS, (id) => id === "send")).toBe("send");
    expect(shortcutFor(key("Enter", { ctrlKey: true }), DEFAULT_SHORTCUTS, (id) => id !== "send")).toBeNull();
    expect(shortcutProblem("send", "s")).toMatch(/Ctrl o Alt/);
    expect(shortcutProblem("trash", "Enter")).toMatch(/moverse/);
    expect(shortcutProblem("trash", "Delete")).toBeNull();
    expect(comboLabel("Ctrl+Enter")).toBe("Ctrl + Intro");
    expect(comboLabel("Ctrl++")).toBe("Ctrl + +");
  });
});
