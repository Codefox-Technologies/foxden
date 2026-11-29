/**
 * Renders the camera tile's shipped-asset artwork from @codefox/brand vectors.
 *
 *   node scripts/render-tile-cards.mjs            # write the assets
 *   node scripts/render-tile-cards.mjs --verify   # …and prove the split is exact
 *
 * Outputs (committed — regenerate with this script, never hand-edit; brand
 * law 06: assets flow from the brand package or not at all):
 *
 *   assets/tile/head-arctic.png          arctic fox head, transparent, ink-tight
 *   assets/tile/head-codefox.png         parent fox head, transparent, ink-tight
 *   assets/tile/wordmark-arctic-meet.png ARCTIC MEET type ALONE, transparent
 *   assets/tile/byline-by-codefox.png    the "by Codefox" device, transparent
 *   assets/tile/arctic-card.png          full-bleed 1280x720 endpoint card
 *   assets/tile/codefox-card.png         full-bleed 1280x720 endpoint card
 *
 * PARTICIPANT GRAMMAR (founder ruling). Google Meet draws a
 * participant as a centred avatar with the name beneath it, and the bot IS a
 * participant — so the tile is a centred HEAD, the ARCTIC MEET name beneath it,
 * and the "by Codefox" byline beneath that. A head-left lockup card would read
 * as somebody's logo dropped into the call. The stacked arrangement is
 * tile-internal (brand.md §5's camera-tile ruling), NOT a new fleet lockup:
 * nothing here ships back into packages/brand.
 *
 * THE SPLIT IS A RE-ARRANGEMENT OF SHIPPED OUTLINES, NEVER A RE-TYPESETTING.
 * `den/arctic-lockup-on-dark.svg` is structured as a nested <svg> carrying the
 * head, then a <g> carrying the ARCTIC MEET type as paths. `splitLockup()`
 * lifts those two nodes VERBATIM — the type keeps its own `d` attributes, and
 * only gains a tight viewBox measured off its own ink. Montserrat (the lockup
 * face) is not installed here and is not needed; --verify renders the derived
 * type back against the type region of the original and asserts the outlines
 * are pixel-identical.
 *
 * The cards are the ONLY resting frames the tile ever shows (spec: "motion
 * illustration" ruling — a generated frame is never a mark), so their ground,
 * glow and geometry are derived from `src/worker/camera.ts` draw() rather than
 * eyeballed: same den-ink field, same radial glow centre/radius/alpha, same
 * LAYOUT fractions — at 2x the 640x360 tile, so Meet's upscale has pixels to
 * work with. Both cards share an IDENTICAL lower block (name + byline) and
 * differ only in the head: the beat morphs the head alone, because a
 * participant's name may not change mid-call and "by Codefox" is the standing
 * attribution.
 *
 * sharp is not a dependency of bot-service (the runtime never rasterizes). It
 * is resolved from a sibling workspace's node_modules; set SHARP_MODULES_DIR to
 * a directory containing `sharp/` if none of the defaults are installed (e.g.
 * in a git worktree, which has no installs of its own).
 */

import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BOT = resolve(HERE, "..");
const REPO = resolve(HERE, "../../../.."); // scripts -> bot-service -> recall -> products -> repo
const BRAND = join(REPO, "packages/brand/assets");
const OUT = join(BOT, "assets/tile");
const VERIFY = process.argv.includes("--verify");

// sharp, from whichever workspace has it installed.

function loadSharp() {
  const candidates = [
    process.env.SHARP_MODULES_DIR,
    join(REPO, "products/arctic/node_modules"), // the app's own install
    join(REPO, "packages/shared/node_modules"),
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

// Geometry + colour, transcribed from src/worker/camera.ts draw().

const TILE_W = 640; // CameraPageOpts defaults — the tile we render 2x of
const TILE_H = 360;
const SCALE = 2;
const CARD_W = TILE_W * SCALE; // 1280
const CARD_H = TILE_H * SCALE; // 720

/** Den ground dark, --brand-den-ground-dark (tokens/products.json). */
const GROUND = "#15130E";
/** Arctic accent.dark #7FB9D8 = rgb(127,185,216) (products.json id "recall"). */
const ARCTIC_GLOW = "#7FB9D8";
/** THE orange — parent accent #E9843A = rgb(233,132,58) (tokens/core.json). */
const CODEFOX_GLOW = "#E9843A";

// camera.ts: createRadialGradient(w/2, h/2 - 14, 10, w/2, h/2 - 14, 150 + 25*pulse)
// with alpha 0.28 + 0.1*pulse. Baked at mid-pulse (pulse = 0.5) so a crossfade
// between the live card and a baked card lands mid-breath: alpha 0.33, r 162.5.
// Mid-pulse is also where the breathing SCALE is exactly 1 (1 + 0.03*sin, sin =
// 0), which is why the stack below is composited at its unscaled size.
const GLOW_CX = (TILE_W / 2) * SCALE; // 640
const GLOW_CY = (TILE_H / 2 - 14) * SCALE; // 332
const GLOW_R0 = 10 * SCALE; // 20
const GLOW_R1 = (150 + 25 * 0.5) * SCALE; // 325
const ARCTIC_ALPHA = 0.28 + 0.1 * 0.5; // 0.33
const CODEFOX_ALPHA = 0.3; // parent beat sits a touch quieter than home ground

/**
 * LAYOUT — the participant stack, as fractions of the TILE (never the card).
 *
 * SINGLE SOURCE OF TRUTH, and it is shared by copy: `setupVirtualCamera` in
 * src/worker/camera.ts is serialized into the Meet page and may not import
 * anything, so the same six numbers are spelled there as literals under the
 * same names. `camera.test.ts` ("the layout contract") reads BOTH files and
 * fails if they ever disagree — the cards are the crossfade partner of the live
 * idle draw and the first frame of every generated clip, so a card whose stack
 * sat anywhere else would pop at every handoff.
 *
 * Sizes are driven by the axis that governs each element: the head by HEIGHT
 * (it is the avatar, and the lockup grammar sizes a leading mark by ink height
 * — brand.md §4), the two type lines by WIDTH (legibility in a Meet grid is a
 * question of how wide the word runs).
 */
const LAYOUT = {
  /** Head ink height / tile height. Avatar-scale: the dominant element. */
  headFraction: 0.365,
  /** ARCTIC MEET ink width / tile width. */
  nameFraction: 0.4,
  /** "by Codefox" ink width / tile width — subordinate to the name. */
  bylineFraction: 0.175,
  /** Head ink → name ink gap / tile height. */
  gapHeadName: 0.045,
  /** Name ink → byline ink gap / tile height. */
  gapNameByline: 0.033,
};

/** LAYOUT at card scale — what actually gets composited below. */
const HEAD_H = TILE_H * LAYOUT.headFraction * SCALE; // 288
const NAME_W = TILE_W * LAYOUT.nameFraction * SCALE; // 512
const BYLINE_W = TILE_W * LAYOUT.bylineFraction * SCALE; // 224
const GAP_HEAD_NAME = TILE_H * LAYOUT.gapHeadName * SCALE; // 32.4
const GAP_NAME_BYLINE = TILE_H * LAYOUT.gapNameByline * SCALE; // 23.76

/**
 * Where the live status block's topmost ink sits, in CARD px from the top —
 * the floor this composition has to clear. Not a layout input (the stack
 * centres on the card's own centre, full stop): a constraint, reported on
 * every run so a layout change cannot quietly crowd the REC line.
 *
 * camera.ts draws, in tile coords: the recording dot as an arc at cy h−58 with
 * r 6 (top h−64), the REC/status line at baseline h−51 in 20px type, and the
 * help hint at baseline h−22. Measured off a real Chromium render of that
 * block rather than assumed from font metrics, the highest status ink is the
 * REC cap top at h−65 tile px = CARD_H − 130.
 */
const STATUS_INK_TOP = CARD_H - 130; // 590
/** Below this much clearance, say so loudly — the founder trades sizes, not us. */
const CLEARANCE_FLOOR = 25;

const ARCTIC_LOCKUP = join(BRAND, "den/arctic-lockup-on-dark.svg");
/** The arctic head's own standalone vector — the split's fidelity reference. */
const ARCTIC_HEAD = join(BRAND, "den/arctic.svg");
/** The parent fox head. NOT the wordmark lockup: the beat morphs heads only. */
const CODEFOX_HEAD = join(BRAND, "codefox/fox.svg");
/**
 * The byline device, outlined to paths for exactly this reason ("so image
 * contexts render them without webfonts", brand.md §1). Rasterizing the shipped
 * vector is what keeps "Codefox" in Sora 600 / #E9843A on a canvas that cannot
 * load a webfont — and keeps the card and the live draw glyph-identical.
 */
const BYLINE = join(BRAND, "lockups/byline-dark.svg");

// The split: shipped outlines, re-arranged. Never re-typeset.

const NS = 'xmlns="http://www.w3.org/2000/svg"';

/**
 * Pull the head and the type out of a den word-pair lockup, verbatim.
 *
 * The shipped file is `<svg viewBox=…><svg …>head paths</svg><g …>type
 * paths</g></svg>`. The head node already carries its own square, ink-tight
 * viewBox (it is `den/<species>.svg`), so it lifts straight out. The type node
 * keeps its `transform` and its path data untouched and is re-origined by
 * wrapping it in a viewBox measured off its own ink — no coordinate is
 * rewritten, so the outlines cannot drift.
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

  // The head node's own viewBox is the standalone species mark's box; drop the
  // x/y/width/height placement attributes the lockup used to seat it.
  const headViewBox = headNode.match(/viewBox="([^"]+)"/);
  if (!headViewBox) throw new Error("nested head <svg> has no viewBox");
  const headInner = headNode.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");

  return {
    viewBox,
    typeNode,
    headSvg: `<svg ${NS} viewBox="${headViewBox[1]}">${headInner}</svg>`,
    /** Still in the LOCKUP's coordinate space — re-origined by inkTight(). */
    typeInLockupSpace: `<svg ${NS} viewBox="${viewBox.join(" ")}">${typeNode}</svg>`,
  };
}

/**
 * Edit the ROOT <svg> tag only. Brand vectors open with a provenance comment
 * (`codefox/fox.svg` does), and one of them already ships width/height
 * attributes (`lockups/byline-dark.svg`), so neither `^<svg` nor a bare
 * attribute regex over the whole file is safe.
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
 * Render an SVG so that ONE axis lands on an exact pixel count, as raw RGBA.
 *
 * Not `metadata()` + `resize()`: an SVG whose only intrinsic size is a
 * fractional viewBox (which every ink-tight box is) reports INTEGER natural
 * dimensions, and rendering into that rounded box makes preserveAspectRatio
 * letterbox — 512 px of ARCTIC MEET came out 508 px wide and drifting. Instead
 * the viewport is stated outright: exact on the governing axis, one pixel of
 * slack on the other so `meet` can never pick the other ratio, top-left
 * anchored so the ink starts at (0,0) with no centring half-pixel.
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

/** Raw RGBA → a PNG buffer of the same pixels. */
const toPng = ({ data, info }) =>
  sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
    .png({ compressionLevel: 9 })
    .toBuffer();

/** The alpha bounding box of a raw RGBA buffer, in pixels. */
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

/** Measurement resolution for the ink box — 0.03% of a lockup's width. */
const PROBE_PX = 4000;

/**
 * Re-origin an SVG onto a viewBox that hugs its own ink ("boxes hug ink",
 * brand.md §4), measured rather than typed in. The paths are untouched.
 */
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
 * Rasterize to an exact pixel size on one axis, rendering the vector AT that
 * size rather than upscaling a 72dpi raster (which is what makes marks mushy),
 * and cropped to its own ink — the stack below places assets by their ink, so
 * a stray transparent margin would be a silent layout offset.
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

// Rendering

/** The baked radial glow, as an SVG buffer sharp can composite. */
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

/**
 * One endpoint card: ground, baked glow, then the participant stack — head,
 * name, byline — centred in the identity zone above the status band. `head` is
 * the ONLY argument that differs between the two cards.
 */
async function renderCard({ out, head, name, byline, glowColor, glowAlpha }) {
  const stackH = head.info.height + GAP_HEAD_NAME + name.info.height + GAP_NAME_BYLINE + byline.info.height;
  // Dead centre. Every render is ink-tight, so this centres INK, not a padded
  // box around it — the card's ink bbox straddles CARD_H/2 exactly.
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
 * Prove the derived type IS the shipped outline. Three claims, three checks:
 *
 * 1. VERBATIM — the type node is a character-for-character substring of the
 *    shipped file, so every `d` is the outline Montserrat was set into once,
 *    in 2026, by the type run that cut the lockups. Nothing was re-set here.
 * 2. TIGHT — the measured viewBox reproduces the type's ink box in the
 *    lockup's own space to a fraction of a pixel at PROBE_PX, so the wrapper
 *    neither clips a glyph edge nor pads the box.
 * 3. IDENTICAL PIXELS — the UNTOUCHED lockup file, rendered through that same
 *    window at the same viewport, is bit-identical to the derived asset. This
 *    is what catches a lost `transform`, a dropped node, a colour that came
 *    from somewhere other than the shipped paths, or ink from a neighbour
 *    bleeding into the window.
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

  // The whole shipped file, windowed by the derived asset's own viewBox: the
  // head sits outside it and clips away, leaving exactly the type.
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

  // Fidelity gate #1, free and unconditional: the head we lift out of the
  // lockup must BE the shipped standalone species mark, byte for byte.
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

  // The two cards' lower bands must be identical in position — the beat morphs
  // the head and nothing else, and a name that shifted mid-morph would be a
  // participant renaming themselves mid-call.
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
