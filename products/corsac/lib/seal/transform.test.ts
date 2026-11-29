import { PDFDocument, PDFName, PDFNumber, degrees } from "@cantoo/pdf-lib";
import { describe, expect, it } from "vitest";
import {
  fieldUserRect,
  imageAnchor,
  pageGeometry,
  textAnchor,
  viewportPointToUser,
  type PageGeometry,
} from "./transform";

/**
 * Every expected number below is HAND-COMPUTED from the task-brief transform
 * table (viewport→user inverse per rotation, CropBox [x0,y0,x1,y1]), never
 * derived by running the code under test. Fixtures: a 612×792 page, CropBox
 * [0,0,612,792] ("plain") and shifted [50,30,562,762], field
 * {x:0.25, y:0.125, w:0.5, h:0.0625}.
 */

const FIELD = { x: 0.25, y: 0.125, w: 0.5, h: 0.0625 };

/** Geometry literals built by the brief's table (vw/vh swap on 90/270). */
function geo(rot: 0 | 90 | 180 | 270, [x0, y0, x1, y1]: number[]): PageGeometry {
  const swap = rot === 90 || rot === 270;
  return {
    rot,
    x0,
    y0,
    x1,
    y1,
    vw: swap ? y1 - y0 : x1 - x0,
    vh: swap ? x1 - x0 : y1 - y0,
  };
}

const PLAIN = [0, 0, 612, 792];
const SHIFTED = [50, 30, 562, 762];

function expectClose(actual: Record<string, number>, expected: Record<string, number>) {
  for (const [k, v] of Object.entries(expected)) expect(actual[k], k).toBeCloseTo(v, 6);
}

describe("viewportPointToUser", () => {
  // Point (10, 20): row-by-row application of the brief's table.
  it("maps a viewport point for all four rotations, plain CropBox", () => {
    expectClose(viewportPointToUser(geo(0, PLAIN), 10, 20), { x: 10, y: 772 });
    expectClose(viewportPointToUser(geo(90, PLAIN), 10, 20), { x: 20, y: 10 });
    expectClose(viewportPointToUser(geo(180, PLAIN), 10, 20), { x: 602, y: 20 });
    expectClose(viewportPointToUser(geo(270, PLAIN), 10, 20), { x: 592, y: 782 });
  });
  it("maps a viewport point for all four rotations, shifted CropBox", () => {
    expectClose(viewportPointToUser(geo(0, SHIFTED), 10, 20), { x: 60, y: 742 });
    expectClose(viewportPointToUser(geo(90, SHIFTED), 10, 20), { x: 70, y: 40 });
    expectClose(viewportPointToUser(geo(180, SHIFTED), 10, 20), { x: 552, y: 50 });
    expectClose(viewportPointToUser(geo(270, SHIFTED), 10, 20), { x: 542, y: 752 });
  });
});

describe("fieldUserRect", () => {
  // Plain: R0/R180 viewport rect left=153 top=99 w=306 h=49.5;
  //        R90/R270 (vw=792, vh=612) left=198 top=76.5 w=396 h=38.25.
  it("computes the axis-aligned user rect, plain CropBox", () => {
    expectClose(fieldUserRect(geo(0, PLAIN), FIELD), { x: 153, y: 643.5, w: 306, h: 49.5 });
    expectClose(fieldUserRect(geo(90, PLAIN), FIELD), { x: 76.5, y: 198, w: 38.25, h: 396 });
    expectClose(fieldUserRect(geo(180, PLAIN), FIELD), { x: 153, y: 99, w: 306, h: 49.5 });
    expectClose(fieldUserRect(geo(270, PLAIN), FIELD), { x: 497.25, y: 198, w: 38.25, h: 396 });
  });
  // Shifted: R0/R180 (vw=512, vh=732) left=128 top=91.5 w=256 h=45.75;
  //          R90/R270 (vw=732, vh=512) left=183 top=64 w=366 h=32.
  it("computes the axis-aligned user rect, shifted CropBox", () => {
    expectClose(fieldUserRect(geo(0, SHIFTED), FIELD), { x: 178, y: 624.75, w: 256, h: 45.75 });
    expectClose(fieldUserRect(geo(90, SHIFTED), FIELD), { x: 114, y: 213, w: 32, h: 366 });
    expectClose(fieldUserRect(geo(180, SHIFTED), FIELD), { x: 178, y: 121.5, w: 256, h: 45.75 });
    expectClose(fieldUserRect(geo(270, SHIFTED), FIELD), { x: 466, y: 213, w: 32, h: 366 });
  });
});

describe("imageAnchor", () => {
  it("anchors the rotate-about-origin corner, plain CropBox", () => {
    expectClose(imageAnchor(geo(0, PLAIN), FIELD), {
      x: 153, y: 643.5, width: 306, height: 49.5, rotate: 0,
    });
    expectClose(imageAnchor(geo(90, PLAIN), FIELD), {
      x: 114.75, y: 198, width: 396, height: 38.25, rotate: 90,
    });
    expectClose(imageAnchor(geo(180, PLAIN), FIELD), {
      x: 459, y: 148.5, width: 306, height: 49.5, rotate: 180,
    });
    expectClose(imageAnchor(geo(270, PLAIN), FIELD), {
      x: 497.25, y: 594, width: 396, height: 38.25, rotate: 270,
    });
  });
  it("anchors the rotate-about-origin corner, shifted CropBox", () => {
    expectClose(imageAnchor(geo(0, SHIFTED), FIELD), {
      x: 178, y: 624.75, width: 256, height: 45.75, rotate: 0,
    });
    expectClose(imageAnchor(geo(90, SHIFTED), FIELD), {
      x: 146, y: 213, width: 366, height: 32, rotate: 90,
    });
    expectClose(imageAnchor(geo(180, SHIFTED), FIELD), {
      x: 434, y: 167.25, width: 256, height: 45.75, rotate: 180,
    });
    expectClose(imageAnchor(geo(270, SHIFTED), FIELD), {
      x: 466, y: 579, width: 366, height: 32, rotate: 270,
    });
  });
});

describe("textAnchor", () => {
  // Baseline convention (documented in transform.ts): viewport point
  // (left + 2, top + (rectH + 0.7·fontSize)/2), mapped by the table.
  // fontSize 14 ⇒ cap allowance 9.8.
  it("places the baseline inside the rect, plain CropBox", () => {
    // R0/R180: bx=155, by=99+(49.5+9.8)/2=128.65
    expectClose(textAnchor(geo(0, PLAIN), FIELD, 14), { x: 155, y: 663.35, rotate: 0 });
    expectClose(textAnchor(geo(180, PLAIN), FIELD, 14), { x: 457, y: 128.65, rotate: 180 });
    // R90/R270: bx=200, by=76.5+(38.25+9.8)/2=100.525
    expectClose(textAnchor(geo(90, PLAIN), FIELD, 14), { x: 100.525, y: 200, rotate: 90 });
    expectClose(textAnchor(geo(270, PLAIN), FIELD, 14), { x: 511.475, y: 592, rotate: 270 });
  });
  it("places the baseline inside the rect, shifted CropBox", () => {
    // R0/R180: bx=130, by=91.5+(45.75+9.8)/2=119.275
    expectClose(textAnchor(geo(0, SHIFTED), FIELD, 14), { x: 180, y: 642.725, rotate: 0 });
    expectClose(textAnchor(geo(180, SHIFTED), FIELD, 14), { x: 432, y: 149.275, rotate: 180 });
    // R90/R270: bx=185, by=64+(32+9.8)/2=84.9
    expectClose(textAnchor(geo(90, SHIFTED), FIELD, 14), { x: 134.9, y: 215, rotate: 90 });
    expectClose(textAnchor(geo(270, SHIFTED), FIELD, 14), { x: 477.1, y: 577, rotate: 270 });
  });
});

describe("pageGeometry", () => {
  async function makePage(rot?: number, crop?: [number, number, number, number]) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    if (rot !== undefined) page.setRotation(degrees(rot));
    if (crop) page.setCropBox(...crop); // (x, y, width, height)
    return page;
  }

  it("reads MediaBox when no CropBox exists", async () => {
    expect(pageGeometry(await makePage())).toEqual({
      rot: 0, x0: 0, y0: 0, x1: 612, y1: 792, vw: 612, vh: 792,
    });
  });
  it("swaps viewport dims on 90/270 and keeps them on 180", async () => {
    expect(pageGeometry(await makePage(90))).toMatchObject({ rot: 90, vw: 792, vh: 612 });
    expect(pageGeometry(await makePage(180))).toMatchObject({ rot: 180, vw: 612, vh: 792 });
    expect(pageGeometry(await makePage(270))).toMatchObject({ rot: 270, vw: 792, vh: 612 });
  });
  it("prefers the CropBox over the MediaBox", async () => {
    // setCropBox takes width/height: (50, 30, 512, 732) ⇒ [50,30,562,762]
    expect(pageGeometry(await makePage(0, [50, 30, 512, 732]))).toEqual({
      rot: 0, x0: 50, y0: 30, x1: 562, y1: 762, vw: 512, vh: 732,
    });
    expect(pageGeometry(await makePage(90, [50, 30, 512, 732]))).toMatchObject({
      rot: 90, vw: 732, vh: 512,
    });
  });
  it("normalizes negative and ≥360 rotations", async () => {
    expect(pageGeometry(await makePage(-90)).rot).toBe(270);
    expect(pageGeometry(await makePage(450)).rot).toBe(90);
  });
  it("throws on a non-90°-multiple /Rotate", async () => {
    const page = await makePage();
    page.node.set(PDFName.of("Rotate"), PDFNumber.of(45));
    expect(() => pageGeometry(page)).toThrow(/rotation/i);
  });
});
