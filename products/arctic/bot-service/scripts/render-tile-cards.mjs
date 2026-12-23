/**
 * Renders the camera tile's artwork from @codefox/brand's vectors into assets/tile/. The outputs are
 * committed: regenerate them with this script, never by hand.
 * node scripts/render-tile-cards.mjs            # write the assets
 * node scripts/render-tile-cards.mjs --verify   # and prove the split is exact
 * The type is lifted from the shipped lockup's own paths, never set again. Ground, glow and layout come from
 * `src/worker/camera.ts` draw(), at 2x the 640x360 tile. The two cards differ only in the head: a
 * participant's name may not change mid-call.
 * sharp is not a dependency here; it is found in a sibling's node_modules, or in SHARP_MODULES_DIR.
 */

import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BOT = resolve(HERE, "..");
const REPO = resolve(HERE, "../../../..");
const BRAND = join(REPO, "packages/brand/assets");
const OUT = join(BOT, "assets/tile");
const VERIFY = process.argv.includes("--verify");

function loadSharp() {
  const candidates = [
    process.env.SHARP_MODULES_DIR,
    join(REPO, "products/arctic/node_modules"), // the app's own install
    join(REPO, "products/arctic/node_modules/.pnpm/node_modules"), // pnpm's hidden hoist
    join(REPO, "node_modules"),
  ].filter(Boolean);
  const tried = [];
  for (const dir of candidates) {
    try {
      return createRequire(join(dir, "/"))("sharp");
    } catch {
      tried.push(dir);
    }
  }
  throw new Error(
    "sharp not found. Install it in one of:\n  " +
      tried.join("\n  ") +
      "\nor point SHARP_MODULES_DIR at a directory containing sharp/.",
  );
}

const sharp = loadSharp();

// Copied from src/worker/camera.ts draw().

const TILE_W = 640; // CameraPageOpts defaults
const TILE_H = 360;
const SCALE = 2;
const CARD_W = TILE_W * SCALE; // 1280
const CARD_H = TILE_H * SCALE; // 720

/** --brand-den-ground-dark (tokens/products.json). */
const GROUND = "#15130E";
/** Arctic accent.dark, rgb(127,185,216) (products.json id "recall"). */
const ARCTIC_GLOW = "#7FB9D8";
/** The parent accent, rgb(233,132,58) (tokens/core.json). */
const CODEFOX_GLOW = "#E9843A";

// camera.ts's gradient at mid-pulse, so a crossfade between the live card and a baked one matches: alpha 0.33,
// r 162.5, and a breathing scale of exactly 1.
const GLOW_CX = (TILE_W / 2) * SCALE; // 640
const GLOW_CY = (TILE_H / 2 - 14) * SCALE; // 332
const GLOW_R0 = 10 * SCALE; // 20
const GLOW_R1 = (150 + 25 * 0.5) * SCALE; // 325
const ARCTIC_ALPHA = 0.28 + 0.1 * 0.5; // 0.33
const CODEFOX_ALPHA = 0.3; // Slightly quieter than Arctic's.

/**
 * The stack, as fractions of the tile. `setupVirtualCamera` in src/worker/camera.ts is serialized into the
 * page and cannot import, so it spells the same numbers: change both, or the picture jumps at every handoff
 * between a card and the live draw. The head is sized by height, the two lines of type by width.
 */
const LAYOUT = {
  /** Head ink height / tile height. */
  headFraction: 0.365,
  nameFraction: 0.4,
  /** "by Codefox" ink width / tile width. */
  bylineFraction: 0.175,
  gapHeadName: 0.045,
  gapNameByline: 0.033,
};

const HEAD_H = TILE_H * LAYOUT.headFraction * SCALE; // 288
const NAME_W = TILE_W * LAYOUT.nameFraction * SCALE; // 512
const BYLINE_W = TILE_W * LAYOUT.bylineFraction * SCALE; // 224
const GAP_HEAD_NAME = TILE_H * LAYOUT.gapHeadName * SCALE; // 32.4
const GAP_NAME_BYLINE = TILE_H * LAYOUT.gapNameByline * SCALE; // 23.76

/**
 * The topmost ink of the live status block (the REC cap, h-65 in tile px), which this stack must clear.
 * Reported on every run, not a layout input.
 */
const STATUS_INK_TOP = CARD_H - 130; // 590
const CLEARANCE_FLOOR = 25;

const ARCTIC_LOCKUP = join(BRAND, "den/arctic-lockup-on-dark.svg");
const ARCTIC_HEAD = join(BRAND, "den/arctic.svg");
const CODEFOX_HEAD = join(BRAND, "codefox/fox.svg");
/** Already outlined to paths, because the canvas cannot load a webfont. */
const BYLINE = join(BRAND, "lockups/byline-dark.svg");

const NS = 'xmlns="http://www.w3.org/2000/svg"';

/**
 * Takes the head and the type out of the lockup verbatim. The type is moved by a viewBox around its own ink:
 * no coordinate is rewritten.
 */
function splitLockup(svgText) {
  const outer = svgText.match(/<svg[^>]*viewBox="([^"]+)"/);
  if (!outer) throw new Error("lockup has no outer viewBox");
  const viewBox = outer[1].trim().split(/[\s,]+/).map(Number);

  const headStart = svgText.indexOf("<svg", outer.index + outer[0].length);
  const headEnd = svgText.indexOf("</svg>", headStart);
  if (headStart < 0 || headEnd < 0) throw new Error("lockup has no nested head <svg>");
  const headNode = svgText.slice(headStart, headEnd + "</svg>".length);

  const typeStart = svgText.indexOf("<g ", headEnd);
  const typeEnd = svgText.indexOf("</g>", typeStart);
  if (typeStart < 0 || typeEnd < 0) throw new Error("lockup has no type <g>");
  const typeNode = svgText.slice(typeStart, typeEnd + "</g>".length);

  // Drop the placement attributes the lockup used to seat the head.
  const headViewBox = headNode.match(/viewBox="([^"]+)"/);
  if (!headViewBox) throw new Error("nested head <svg> has no viewBox");
  const headInner = headNode.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");

  return {
    viewBox,
    typeNode,
    headSvg: `<svg ${NS} viewBox="${headViewBox[1]}">${headInner}</svg>`,
    /** Still in the lockup's coordinates; inkTight() moves it. */
    typeInLockupSpace: `<svg ${NS} viewBox="${viewBox.join(" ")}">${typeNode}</svg>`,
  };
}

/**
 * The root <svg> tag only: brand vectors can open with a comment, and one already has width and height, so
 * neither `^<svg` nor a regex over the whole file is safe.
 */
function rootTag(svg) {
  const start = svg.indexOf("<svg");
  const end = svg.indexOf(">", start);
  if (start < 0 || end < 0) throw new Error("not an SVG");
  return { start, end: end + 1, tag: svg.slice(start, end + 1) };
}
const rootSvg = (svg, edit) => {
  const { start, end, tag } = rootTag(svg);
  return svg.slice(0, start) + edit(tag) + svg.slice(end);
};
const viewBoxOf = (svg) => {
  const vb = rootTag(svg).tag.match(/viewBox="([^"]+)"/);
  if (!vb) throw new Error("SVG root has no viewBox");
  return vb[1].trim().split(/[\s,]+/).map(Number);
};
const setViewBox = (svg, vb) =>
  rootSvg(svg, (tag) => tag.replace(/viewBox="[^"]+"/, `viewBox="${vb.join(" ")}"`));

/**
 * Not `metadata()` + `resize()`: an SVG with a fractional viewBox reports whole dimensions, and rendering into
 * that box letterboxes it. The viewport is exact on one axis with a pixel of slack on the other, anchored top
 * left.
 */
async function raw(svg, targetPx, axis) {
  const vb = viewBoxOf(svg);
  const s = axis === "height" ? targetPx / vb[3] : targetPx / vb[2];
  const width = axis === "height" ? Math.ceil(vb[2] * s) + 1 : Math.round(targetPx);
  const height = axis === "height" ? Math.round(targetPx) : Math.ceil(vb[3] * s) + 1;
  const viewport = rootSvg(svg, (tag) =>
    tag
      .replace(/\s(width|height|preserveAspectRatio)="[^"]*"/g, "")
      .replace(/^<svg/, `<svg width="${width}" height="${height}" preserveAspectRatio="xMinYMin meet"`),
  );
  return sharp(Buffer.from(viewport)).raw().toBuffer({ resolveWithObject: true });
}

const toPng = ({ data, info }) =>
  sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
    .png({ compressionLevel: 9 })
    .toBuffer();

function alphaBox({ data, info }) {
  let minX = info.width;
  let minY = info.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * info.channels + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) throw new Error("asset has no ink");
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

const PROBE_PX = 4000;

/** Puts an SVG on a viewBox that hugs its own ink. The paths are untouched. */
async function inkTight(svg) {
  const viewBox = viewBoxOf(svg);
  const probe = await raw(svg, PROBE_PX, "width");
  const box = alphaBox(probe);
  const unitsPerPx = viewBox[2] / PROBE_PX;
  const tight = [
    viewBox[0] + box.x * unitsPerPx,
    viewBox[1] + box.y * unitsPerPx,
    box.w * unitsPerPx,
    box.h * unitsPerPx,
  ];
  return setViewBox(svg, tight.map((n) => n.toFixed(4)));
}

/**
 * Renders the vector at the target size, never upscaled, and crops to its ink: the stack places assets by ink,
 * so a transparent margin would shift the layout.
 */
async function rasterize(svg, targetPx, axis = "width") {
  const rendered = await raw(svg, targetPx, axis);
  const box = alphaBox(rendered);
  const cut = await sharp(rendered.data, {
    raw: { width: rendered.info.width, height: rendered.info.height, channels: rendered.info.channels },
  })
    .extract({ left: box.x, top: box.y, width: box.w, height: box.h })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data: await toPng(cut), info: { width: box.w, height: box.h } };
}

function glowSvg(color, alpha) {
  const inner = (GLOW_R0 / GLOW_R1).toFixed(4);
  return Buffer.from(
    `<svg ${NS} width="${CARD_W}" height="${CARD_H}">` +
      `<defs><radialGradient id="glow" gradientUnits="userSpaceOnUse" ` +
      `cx="${GLOW_CX}" cy="${GLOW_CY}" r="${GLOW_R1}">` +
      `<stop offset="0" stop-color="${color}" stop-opacity="${alpha}"/>` +
      `<stop offset="${inner}" stop-color="${color}" stop-opacity="${alpha}"/>` +
      `<stop offset="1" stop-color="${color}" stop-opacity="0"/>` +
      `</radialGradient></defs>` +
      `<rect width="${CARD_W}" height="${CARD_H}" fill="url(#glow)"/></svg>`,
  );
}

/** `head` is the only argument that differs between the two cards. */
async function renderCard({ out, head, name, byline, glowColor, glowAlpha }) {
  const stackH = head.info.height + GAP_HEAD_NAME + name.info.height + GAP_NAME_BYLINE + byline.info.height;
  // Every render is ink-tight, so this centres the ink.
  const top = (CARD_H - stackH) / 2;
  const centred = (img, y) => ({
    input: img.data,
    top: Math.round(y),
    left: Math.round((CARD_W - img.info.width) / 2),
  });
  const nameY = top + head.info.height + GAP_HEAD_NAME;
  const bylineY = nameY + name.info.height + GAP_NAME_BYLINE;
  const png = await sharp({
    create: { width: CARD_W, height: CARD_H, channels: 4, background: GROUND },
  })
    .composite([
      { input: glowSvg(glowColor, glowAlpha), top: 0, left: 0 },
      centred(head, top),
      centred(name, nameY),
      centred(byline, bylineY),
    ])
    .png({ compressionLevel: 9 })
    .toBuffer();
  await writeFile(out, png);
  const bottom = Math.round(bylineY) + byline.info.height;
  const inkW = Math.max(head.info.width, name.info.width, byline.info.width);
  return {
    out,
    width: CARD_W,
    height: CARD_H,
    ink: {
      x: Math.round((CARD_W - inkW) / 2),
      y: Math.round(top),
      w: inkW,
      h: bottom - Math.round(top),
      cx: Math.round((CARD_W - inkW) / 2) + inkW / 2,
      cy: (Math.round(top) + bottom) / 2,
    },
    clearance: STATUS_INK_TOP - bottom,
  };
}

/**
 * Three checks: the type is a verbatim substring of the shipped file, the measured viewBox is tight, and the
 * shipped lockup rendered through the same window is pixel-identical.
 */
async function verifySplit(lockupSvg, split, typeSvg, derived) {
  if (!lockupSvg.includes(split.typeNode)) {
    throw new Error("verify: the type node is not a verbatim substring of the shipped lockup");
  }
  const probe = alphaBox(await raw(split.typeInLockupSpace, PROBE_PX, "width"));
  const tight = viewBoxOf(typeSvg);
  const u = split.viewBox[2] / PROBE_PX;
  const drift = Math.max(
    Math.abs(tight[0] - (split.viewBox[0] + probe.x * u)),
    Math.abs(tight[1] - (split.viewBox[1] + probe.y * u)),
    Math.abs(tight[2] - probe.w * u),
    Math.abs(tight[3] - probe.h * u),
  );
  if (drift > u) throw new Error(`verify: the type viewBox is not ink-tight (${drift.toFixed(4)} units)`);

  // The head sits outside this window and clips away, leaving the type.
  const windowed = setViewBox(lockupSvg, tight);
  const theirs = await raw(windowed, NAME_W, "width");
  const mine = await raw(typeSvg, NAME_W, "width");
  if (theirs.data.length !== mine.data.length) throw new Error("verify: raster size mismatch");
  let worst = 0;
  let differing = 0;
  for (let i = 0; i < theirs.data.length; i++) {
    const d = Math.abs(theirs.data[i] - mine.data[i]);
    if (d > worst) worst = d;
    if (d > 0) differing++;
  }
  console.log(
    `verify: type node verbatim ✓ · viewBox ink-tight to ${drift.toFixed(4)} user units ` +
      `(1 probe px = ${u.toFixed(4)}) ✓ · ${derived.info.width}x${derived.info.height} px vs the ` +
      `untouched lockup through the same window: ${differing} differing samples, worst delta ${worst}/255`,
  );
  if (worst > 0) throw new Error("verify: the derived type is NOT the shipped outline");
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const lockupSvg = await readFile(ARCTIC_LOCKUP, "utf8");
  const split = splitLockup(lockupSvg);

  // The head lifted from the lockup must be the shipped species mark, byte for byte.
  const arcticSvg = await readFile(ARCTIC_HEAD, "utf8");
  const paths = (s) => s.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "").trim();
  if (paths(split.headSvg) !== paths(arcticSvg)) {
    throw new Error("the lockup's head node no longer matches den/arctic.svg: check the split");
  }

  const typeSvg = await inkTight(split.typeInLockupSpace);
  const codefoxSvg = await inkTight(await readFile(CODEFOX_HEAD, "utf8"));
  const bylineSvg = await inkTight(await readFile(BYLINE, "utf8"));

  const headArctic = await rasterize(split.headSvg, HEAD_H, "height");
  const headCodefox = await rasterize(codefoxSvg, HEAD_H, "height");
  const name = await rasterize(typeSvg, NAME_W, "width");
  const byline = await rasterize(bylineSvg, BYLINE_W, "width");

  if (VERIFY) await verifySplit(lockupSvg, split, typeSvg, name);

  const written = [];
  for (const [file, img] of [
    ["head-arctic.png", headArctic],
    ["head-codefox.png", headCodefox],
    ["wordmark-arctic-meet.png", name],
    ["byline-by-codefox.png", byline],
  ]) {
    await writeFile(join(OUT, file), img.data);
    written.push({ out: join(OUT, file), width: img.info.width, height: img.info.height });
  }

  written.push(
    await renderCard({
      out: join(OUT, "arctic-card.png"),
      head: headArctic,
      name,
      byline,
      glowColor: ARCTIC_GLOW,
      glowAlpha: ARCTIC_ALPHA,
    }),
  );
  written.push(
    await renderCard({
      out: join(OUT, "codefox-card.png"),
      head: headCodefox,
      name,
      byline,
      glowColor: CODEFOX_GLOW,
      glowAlpha: CODEFOX_ALPHA,
    }),
  );

  for (const w of written) {
    const ink = w.ink ? `  ink ${w.ink.x},${w.ink.y} ${w.ink.w}x${w.ink.h} · centre (${w.ink.cx}, ${w.ink.cy})` : "";
    console.log(`${w.out.replace(BOT + "/", "")}  ${w.width}x${w.height}${ink}`);
  }

  // The lower bands must match exactly: only the head changes mid-call.
  const [a, b] = written.filter((w) => w.ink).map((w) => w.ink);
  if (a.y !== b.y || a.h !== b.h) throw new Error("the two cards' stacks are not in the same place");

  const clearance = Math.min(...written.filter((w) => w.clearance !== undefined).map((w) => w.clearance));
  const verdict = clearance < 0 ? "OVERLAPS" : clearance < CLEARANCE_FLOOR ? "TIGHT" : "ok";
  console.log(
    `stack ink centres on y ${a.y + a.h / 2} of ${CARD_H} (card centre ${CARD_H / 2}) · ` +
      `byline bottom to status ink top: ${clearance} card px: ${verdict}` +
      (clearance < CLEARANCE_FLOOR ? ` (< ${CLEARANCE_FLOOR}: trade head or byline size deliberately)` : ""),
  );
  if (clearance < 0) throw new Error("the stack collides with the live status block");
}

await main();
