import { describe, expect, it } from "vitest";
import { contrast, darkBackground, parseColor, readable, type Rgb } from "../web/src/darkMail.js";

const PANEL: Rgb = [32, 33, 36];

describe("correos en el tema oscuro", () => {
  it("lee los colores calculados", () => {
    expect(parseColor("rgb(1, 2, 3)")).toEqual([1, 2, 3]);
    expect(parseColor("rgba(1, 2, 3, 0.5)")).toEqual([1, 2, 3]);
    for (const c of ["rgba(0, 0, 0, 0)", "transparent", "color(srgb 1 1 1)"]) expect(parseColor(c)).toBeNull();
  });

  it("quita los blancos, oscurece los claros con tono y deja los demás", () => {
    for (const c of [[255, 255, 255], [240, 240, 240], [250, 249, 246]] as Rgb[]) expect(darkBackground(c)).toBe("none");
    const blue = darkBackground([229, 240, 250]) as Rgb;
    expect(blue[2]).toBeGreaterThan(blue[0]);
    expect(contrast(blue, [255, 255, 255])).toBeGreaterThan(7);
    for (const c of [[15, 108, 189], [0, 0, 0], [200, 30, 30]] as Rgb[]) expect(darkBackground(c)).toBeNull();
  });

  it("el texto siempre se lee y conserva el tono", () => {
    for (const c of [[0, 0, 0], [27, 27, 27], [5, 99, 193], [180, 0, 0], [0, 0, 128], [119, 119, 119], [0, 90, 40]] as Rgb[]) expect(contrast(readable(c, PANEL), PANEL)).toBeGreaterThanOrEqual(4.5);
    const red = readable([180, 0, 0], PANEL);
    expect(red[0]).toBeGreaterThan(red[1] + 50);
    const light: Rgb = [230, 230, 230];
    expect(readable(light, PANEL)).toBe(light);
  });
});
