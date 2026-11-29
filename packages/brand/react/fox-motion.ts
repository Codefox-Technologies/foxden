// The fox's motion math, copied unchanged from codefox.ai's
// products/web/components/fox-easter-egg-motion.ts, which owns it. The site
// does not reach packages/brand, so a new gesture is added there first and
// copied here; tests/fox-motion.test.mjs checks that every gesture settles.

export type FoxAction = 'walk' | 'peek' | 'tap' | 'stretch' | 'hop' | 'look-back' | 'wave' | 'sniff' | 'listen' | 'prowl' | 'curl' | 'blink' | 'ear' | 'search' | 'flip' | 'hide' | 'tumble' | 'star' | 'hero';

export const FOX_DURATION = 4900;
/** The backflip: where in its flight it tops out (see 'flip'), and the
 *  moment, in ms, its feet touch down. */
export const FLIP_APEX = .6;
export const FLIP_LANDS_AT = 1700;
export const ease = (value: number) => {
  const p = Math.min(1, Math.max(0, value));
  return p * p * (3 - 2 * p);
};

/** A number as the fox writes it: to 0.01, a hundredth of a unit on a
 *  drawing 60px wide, far below a device pixel. A pose that has not visibly
 *  moved then produces the same string, and the renderer skips the write. */
export const r = (n: number) => Math.round(n * 100) / 100 || 0;

/** A template for an SVG attribute, with every number rounded by `r`. */
export const svg = (strings: TemplateStringsArray, ...values: (number | string)[]) =>
  strings.reduce((out, part, i) => {
    const value = values[i - 1];
    return out + (typeof value === 'number' ? r(value) : value) + part;
  });

const beat = (t: number, start: number, rise: number, hold: number, fall = rise) =>
  ease((t - start) / rise) * (1 - ease((t - start - rise - hold) / fall));

// Each page has one short gesture; all values settle before the clock stops.
export function foxPose(action: FoxAction, ms: number) {
  const t = ms / 1000;
  const pose = { x: 0, y: 0, phase: 0, stride: 0, curl: 0, turn: 0, tilt: 0, tail: 0, stretch: 0, paw: 0, ear: 0, blink: 0, impact: 0, flare: 0, drop: 0, spin: 0 };
  switch (action) {
    case 'hero': {
      const walk = ease(t / 2.8);
      pose.x = walk - 1;
      pose.phase = walk * Math.PI * 8;
      pose.stride = Math.sin(walk * Math.PI) ** .3;
      const hop = Math.min(1, Math.max(0, (t - 2.3) / .5));
      pose.drop = ease(hop);
      pose.y = -12 * Math.sin(hop * Math.PI);
      pose.impact = beat(t, 2.82, .055, .02, .2);
      pose.turn = beat(t, 2.85, .25, .6, .3);
      pose.ear = 3 * beat(t, 3.25, .12, .1);
      pose.tail = 7 * beat(t, 3.1, .3, .2);
      pose.curl = ease((t - 3.9) / .9);
      break;
    }
    case 'star': {
      const walk = Math.min(1, Math.max(0, (t - .2) / 1.8));
      const windup = beat(t, 2.1, .22, .06, .1) + beat(t, 2.8, .22, .06, .1);
      pose.impact = beat(t, 2.47, .045, .025, .22) + beat(t, 3.17, .045, .025, .22);
      pose.flare = beat(t, 2.5, .05, .07, .38) + beat(t, 3.2, .05, .07, .38);
      // Normalized travel lets the release panel size the walk to its buttons.
      pose.x = walk - 1;
      pose.phase = walk * Math.PI * 8;
      pose.stride = Math.sin(walk * Math.PI) ** .3;
      pose.paw = 22 * windup - 5 * pose.impact;
      pose.y = pose.impact;
      pose.stretch = -.22 * windup + .12 * pose.impact;
      pose.tilt = -8 * windup + 13 * pose.impact;
      pose.tail = -10 * windup + 7 * beat(t, 3.75, .25, .15);
      pose.turn = ease((t - 3.65) / .5);
      pose.ear = 3 * beat(t, 4.25, .15, .1);
      break;
    }
    case 'walk': {
      // Eased, so the fox sets off and pulls up rather than moving at one speed
      // while the stride fades in and out under it.
      const walk = ease(t / 2.7);
      pose.x = -56 * (1 - walk);
      pose.phase = walk * Math.PI * 8;
      pose.stride = Math.sin(Math.min(1, t / 2.7) * Math.PI) ** .3;
      pose.curl = ease((t - 3.8));
      pose.turn = beat(t, 2.7, .25, .55);
      break;
    }
    case 'peek':
      pose.y = 34 - 18 * ease((t - .25) / .65);
      pose.turn = ease((t - .35) / .65);
      pose.tilt = -9 * beat(t, 1.2, .3, .5);
      break;
    case 'tap':
      pose.tilt = 12 * beat(t, .5, .3, 1.65);
      pose.paw = 9 * (beat(t, 1, .2, .15) + beat(t, 1.85, .2, .15));
      break;
    case 'stretch':
      pose.stretch = beat(t, .4, .65, .45, .6);
      pose.tail = -18 * pose.stretch;
      pose.curl = ease((t - 3.2) / 1.1);
      break;
    case 'hop': {
      const jump = Math.min(1, Math.max(0, (t - .7) / 1.1));
      pose.x = -36 * (1 - jump);
      pose.y = -12 * Math.sin(jump * Math.PI);
      pose.curl = .25 * beat(t, .25, .2, .05) + .2 * beat(t, 1.7, .12, .05);
      pose.turn = beat(t, 2.2, .25, .6);
      break;
    }
    case 'look-back':
      pose.turn = 2 * beat(t, .55, .5, .65, .5);
      pose.tail = 9 * beat(t, 1, .4, .3);
      break;
    case 'wave':
      pose.turn = beat(t, .3, .3, 2.3);
      pose.paw = 14 * (beat(t, 1, .25, .15) + beat(t, 1.8, .25, .15));
      break;
    case 'sniff':
      pose.tilt = 17 * (beat(t, .65, .25, .25) + beat(t, 1.65, .25, .25));
      pose.tail = 8 * beat(t, 2.5, .4, .2);
      break;
    case 'listen':
      pose.turn = ease((t - .3) / .4);
      pose.tilt = -11 * beat(t, 1, .3, .35) + 9 * beat(t, 2.2, .3, .35);
      pose.ear = 3 * beat(t, 3.1, .15, .15);
      break;
    case 'prowl': {
      const walk = ease(t / 2);
      pose.x = 24 * (1 - walk);
      pose.phase = walk * Math.PI * 4;
      pose.stride = Math.sin(Math.min(1, t / 2) * Math.PI) ** .3;
      pose.turn = beat(t, 2.25, .3, .55);
      pose.ear = 4 * beat(t, 3.5, .2, .1);
      break;
    }
    case 'curl':
      pose.curl = ease((t - .4) / 1.3);
      pose.tail = 12 * beat(t, 1.6, .5, .2);
      break;
    case 'blink':
      pose.curl = .55;
      pose.turn = 1;
      pose.blink = beat(t, .7, .15, .15) + beat(t, 1.8, .2, .15);
      break;
    case 'ear':
      pose.curl = 1;
      pose.ear = -6 * beat(t, .7, .2, .25) + 3 * beat(t, 1.6, .15, .1);
      break;
    case 'search':
      pose.turn = 2 * beat(t, .3, .45, .4) + beat(t, 2.2, .35, .55);
      pose.tilt = -6 * beat(t, 2.6, .2, .25);
      break;
    case 'flip': {
      // A standing backflip. It loads (sinks into its legs, tail down, head
      // dipped), launches, tucks and turns over at the top of a real
      // ballistic arc, opens out to land, takes the landing in its legs, and
      // only then looks round at you, pleased with itself.
      const load = beat(t, .3, .38, .06, .08);
      const air = Math.min(1, Math.max(0, (t - .8) / .9));
      const tuck = Math.sin(air * Math.PI) ** 1.5;
      const land = beat(t, 1.7, .06, .05, .38);
      const settle = beat(t, 1.7, .04, .3, .5) * Math.sin((t - 1.7) * Math.PI * 3);
      // Game-feel gravity: it falls 2.25 times harder than it rises, so the
      // same 30px arc spends 60% of its flight going up and 40% coming down.
      // A symmetric parabola reads as floating.
      const rise = Math.min(1, air / FLIP_APEX), fall = Math.max(0, (air - FLIP_APEX) / (1 - FLIP_APEX));
      const height = air < FLIP_APEX ? 1 - (1 - rise) ** 2 : 1 - fall ** 2;
      pose.y = 3 * load - 30 * height + 2.5 * land;
      pose.spin = -360 * ease((air - .08) / .84);
      pose.curl = .42 * load + .55 * tuck + .45 * land;
      pose.stretch = -.12 * load + .22 * beat(t, .72, .05, .06, .12) - .1 * land;
      pose.tail = -14 * load + 18 * tuck + 12 * settle;
      pose.tilt = 10 * load - 8 * land;
      pose.turn = ease((t - 2.4) / .35);
      pose.ear = -4 * tuck + 3 * beat(t, 3, .12, .1);
      break;
    }
    case 'hide':
      // Behind an edge: two ears and a pair of eyes come up, look both ways,
      // duck at something, and creep back up to ears only, where they stay.
      pose.turn = 1 - .45 * beat(t, 1.15, .25, .2) + .45 * beat(t, 1.85, .25, .2);
      pose.y = 34 - 22 * ease((t - .3) / .6) + 22 * ease((t - 2.6) / .18) - 17 * ease((t - 3.4) / .9);
      pose.blink = beat(t, 1, .1, .1);
      pose.ear = 3 * beat(t, 4.3, .12, .1);
      break;
    case 'tumble': {
      // Trots in, catches a paw, rolls once, sits up and shakes it off.
      const walk = Math.min(1, t / 1.4);
      const roll = Math.min(1, Math.max(0, (t - 1.55) / .85));
      pose.x = -58 + 40 * walk + 18 * ease(roll);
      pose.phase = walk * Math.PI * 5;
      pose.stride = Math.sin(walk * Math.PI) ** .3;
      pose.tilt = 16 * beat(t, 1.35, .15, .1, .1) + 10 * Math.sin((t - 2.55) * Math.PI * 4) * beat(t, 2.55, .05, .6, .5);
      // Tucked through the roll, so it reads as a body going over rather than
      // a picture spinning.
      pose.spin = 360 * ease(roll);
      pose.y = -5 * Math.sin(roll * Math.PI);
      pose.curl = Math.max(.6 * Math.sin(roll * Math.PI), .5 * ease((t - 2.4) / .3));
      pose.turn = ease((t - 3.7) / .4);
      pose.ear = 3 * beat(t, 4.2, .12, .1);
      break;
    }
  }
  return pose;
}

export type FoxPose = ReturnType<typeof foxPose>;

/** The head's facets, drawn as a profile facing right and as a face turned
 *  to the viewer, vertex for vertex, so one can morph into the other. The
 *  fills are the Codefox mark's own (brand.md §3): the fox is the logo moving. */
export const FOX_HEAD_FACETS = [
  { fill: '#D66638', profile: [66,24,65,8,76,18,80,10,84,23,91,30,85,36,72,35,65,29], facing: [65,24,64,8,77,18,91,8,90,24,94,29,78,39,62,29,66,22] },
  { fill: '#F7A255', profile: [65,8,68,23,76,18], facing: [64,8,66,22,76,18] },
  { fill: '#783822', profile: [68,14,70,22,73,19], facing: [67,14,68,21,72,18] },
  { fill: '#E9843A', profile: [76,18,80,10,84,23,91,30,78,27,65,29,68,23], facing: [77,18,91,8,90,24,94,29,78,34,62,29,66,22] },
  { fill: '#DFDFE2', profile: [65,29,78,27,91,30,85,36,72,35], facing: [62,29,70,26,78,32,78,38,68,34] },
  { fill: '#DFDFE2', profile: [85,32,85,32,85,32,85,32,85,32], facing: [78,32,86,26,94,29,88,34,78,38] },
  { fill: '#D66638', profile: [78,27,84,23,91,30], facing: [77,21,83,24,78,33] },
  { fill: '#0A0908', profile: [89,29,93,30,90,33,88,31], facing: [75,33,81,33,78,37,76,35] },
];

/**
 * The head for `turn`: 0 is profile facing right, 1 is the face turned to
 * you, 2 is looking back over its shoulder. `ear` swings the ear tips (back
 * is negative); `closed` shuts the eyes. Returns each facet's path, the near
 * eye, and the far eye with how visible it is.
 *
 * From 1 to 2 it is the same profile-to-face morph run backwards and
 * mirrored about the head's centre line, so every step on the way round is a
 * real three-quarter head. (Morphing the face straight into the mirrored
 * profile slid both ears through the middle, where they merged into one
 * spike: fine for a head passing through, broken for one following a
 * pointer.)
 */
export function foxHead(turn: number, ear: number, closed: boolean) {
  const mirrored = turn > 1;
  const u = mirrored ? 2 - turn : turn;
  const mx = (x: number) => (mirrored ? 156 - x : x);
  const facets = FOX_HEAD_FACETS.map(({ profile, facing }) =>
    `M${profile.map((n, i) => {
      const point = n + ((facing[i] ?? n) - n) * u;
      if (i % 2) return r(point);
      return r(mx(point + (n <= 68 && (profile[i + 1] ?? Infinity) <= 14 ? ear : 0)));
    }).join(' ')}Z`);
  const eyeX = 81 - u * 12;
  const eyeEnd = 82 - u * 11;
  const eye = closed
    ? svg`M${mx(eyeX - 1)} 25 Q${mx(eyeX + 1)} 27 ${mx(eyeX + 3)} 25`
    : svg`M${mx(eyeX)} 25 L${mx(eyeEnd)} ${25 + u}`;
  const farEye = closed ? svg`M${mx(82)} 25 Q${mx(84)} 27 ${mx(86)} 25` : svg`M${mx(85)} 25L${mx(83)} 26`;
  return { facets, eye, farEye, farEyeOpacity: r(u) };
}

// The gait is a trot: diagonal legs move together, and each leg spends this
// much of its cycle on the ground. A planted foot travels back at one speed
// (the body's), then swings forward through an arc; the sinusoid it replaced
// had every foot sliding at every speed but that one.
const STANCE = .58;

/** One leg's outline for this instant. Legs are far-hind, far-fore, near-hind,
 *  near-fore; the far-hind and near-fore pair share a phase. */
export function foxLeg(index: number, phase: number, pose: Pick<FoxPose, 'stride' | 'curl' | 'stretch' | 'paw'>) {
  const { stride, curl, stretch, paw } = pose;
  const front = index % 2 === 1;
  const hip = front ? 68 : 43;
  const step = phase + (index === 0 || index === 3 ? Math.PI : 0);
  const u = ((step / (2 * Math.PI)) % 1 + 1) % 1;
  const reach = 7 * stride * (1 - curl);
  const swing = u < STANCE ? 0 : (u - STANCE) / (1 - STANCE);
  const along = u < STANCE ? 1 - 2 * u / STANCE : 2 * ease(swing) - 1;
  const lift = Math.sin(swing * Math.PI) * 5.5 * stride * (1 - curl);
  const foot = hip + along * reach + (front ? stretch * 10 : 0) + (index === 3 ? paw * .45 : 0);
  const y = 55 - lift - (index === 3 ? paw : 0);
  // A swinging leg folds: the joint tucks under and rises with the foot.
  const knee = (hip + foot) / 2 + (front ? -2 : 4) + (front ? -1 : 1) * lift * .3;
  const kneeY = 45 + curl * 6 - lift * .35;
  const top = 35 + curl * 10;
  return svg`M${hip - 3} ${top} L${hip + 3} ${top} L${knee + 2} ${kneeY} L${foot + 1} ${y - 2} L${foot + 4} ${y - 1} L${foot + 4} ${y} L${foot - 2} ${y} L${knee - 2} ${kneeY} Z`;
}

/** How the body answers the legs: it vaults highest over each planted pair
 *  (`bob`), pitches with the push (`sway`), and the head and tail follow a
 *  beat behind (`lag`). All zero when the fox is not striding. */
export function foxGait(phase: number, stride: number) {
  const beat = 2 * (phase - Math.PI * STANCE);
  return { bob: Math.cos(beat) * stride, sway: Math.sin(beat) * stride, lag: Math.cos(beat - .9) * stride };
}

/** Part way from one pose to another, so a gesture that starts mid-motion
 *  never snaps the fox from where it was into where the gesture begins. */
export function blendPose(from: FoxPose, to: FoxPose, k: number): FoxPose {
  const out = { ...to };
  for (const key of Object.keys(to) as (keyof FoxPose)[]) out[key] = from[key] + (to[key] - from[key]) * k;
  return out;
}
