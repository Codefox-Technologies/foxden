import { describe, expect, it } from "vitest";
import { FRAME_POLICY, framedHtml } from "./preview";

const GUARD = `<meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}"><base target="_blank">`;

describe("framedHtml", () => {
  it("puts the guard first in the head, before anything of the file's", () => {
    expect(framedHtml('<!doctype html><html><head><script src="x"></script></head><body>b</body></html>')).toBe(`<!doctype html><html><head>${GUARD}<script src="x"></script></head><body>b</body></html>`);
    expect(framedHtml('<HTML lang="en"><HEAD data-x="1"><title>t</title></HEAD></HTML>')).toBe(`<HTML lang="en"><HEAD data-x="1">${GUARD}<title>t</title></HEAD></HTML>`);
  });
  it("makes a head where there is none, keeping a doctype first", () => {
    expect(framedHtml("<html><body>b</body></html>")).toBe(`<html><head>${GUARD}</head><body>b</body></html>`);
    expect(framedHtml("<!DOCTYPE html><p>b</p>")).toBe(`<!DOCTYPE html>${GUARD}<p>b</p>`);
    expect(framedHtml("<p>b</p>")).toBe(`${GUARD}<p>b</p>`);
  });
  it("is not fooled by a header element", () => {
    expect(framedHtml("<html><header>h</header></html>")).toBe(`<html><head>${GUARD}</head><header>h</header></html>`);
  });
  it("loads nothing from anywhere and submits nothing", () => {
    expect(FRAME_POLICY).toMatch(/^default-src 'none'/);
    expect(FRAME_POLICY).toContain("form-action 'none'");
    expect(FRAME_POLICY).not.toMatch(/https?:|script-src|\*/);
  });
});
