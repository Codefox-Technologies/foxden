"""Draw Sechura's den identity: the head, the word-pair lockups and the app icon.

    python3 scripts/brand/identity.py      (from products/sechura; needs fontTools)

Design lane DS3, 22 Oct 2026 (the founder delegated the pick); the accent
re-picked by lane DS4 the same day under decision O-62 (twilight, below).
Deterministic: the accent is defined once, in OKLCH, in this file. Its four
tokens live in the brand registry (packages/brand/tokens/products.json, the
dormant `sechura` entry, lane CZ), which emits dist/product-sechura.css for
the app; the script checks that entry still equals what it computes, then
paints the head, the lockups and the icon from the same values. Change the
accent here, put the four hexes it prints into products.json, run
`npm run build` in packages/brand, rerun this, and commit everything. The
head and lockups are copied byte for byte to packages/brand/assets/den/.

The head descends from the parent fox, as the den canon asks ("a low-poly
species head descended from the parent fox"; brand.md section 4 binds every
new head to be referenced against the parent, at the parent's facet count,
and painted in its accent rather than the animal's coat). It is the parent's
16 shapes, unchanged in topology, under one smooth warp that gives them the
Sechura fox's proportions: taller, more upright ears and a narrower, longer
muzzle. Shared vertices stay shared, so every facet edge stays straight. Each
of the parent's eight fills becomes a tint of the accent at the lightness and
chroma the Culpeo head uses for the same role, so the two newest heads share
one tonal structure.

The lockups follow packages/brand/scripts/compose.py's den grammar exactly
(head ink 2.125x cap on the cap band, 0.67x cap gap, species in Montserrat 600
caps at 0.067em, descriptor in Fragment Mono 400 at 0.89x, 0.12em, 0.5em gap).
They reuse its type setter (typerun.py) read-only. The head and both lockups
are written twice, byte for byte: into packages/brand/assets/den/, where every
den head lives (lane CN, 22 Oct 2026; the den canon's "head cut into
packages/brand/assets/den/"), and into public/brand/, the app's copy, as every
other den product copies its own. lib/ui/identity.test.ts fails if the two
drift. The app draws the lockup inline from lockup-geometry.ts so the type
follows the in-app theme switch; the SVG files are for everything else.
"""
import json
import math
import re
import sys
from pathlib import Path

APP = Path(__file__).resolve().parents[2]
BRAND = APP.parent.parent / 'packages' / 'brand'
sys.dont_write_bytecode = True  # never leave a __pycache__ in packages/brand
sys.path.insert(0, str(BRAND / 'scripts'))
from typerun import Run  # noqa: E402

OUT = APP / 'public' / 'brand'
DEN = BRAND / 'assets' / 'den'  # the brand package's copy: the canonical one

# ---- the accent: twilight (design lane DS4, decision O-62) -----------------
# One hue in every role. The light accent is also the fill (white on it clears
# AA), the ink is the accent as text on paper, and the dark tint is the accent
# on the ink canvas (and the head's highlight facet). lib/ui/identity.test.ts
# gates every value against the brand's tokens. Why this colour: DS4's report
# and decision O-68 (twilight replaced dusk when Fennec moved to indigo).
ACCENT_LCH = (0.48, 0.17, 308.0)
INK_LCH = (0.43, 0.155, 308.0)
DARK_LCH = (0.76, 0.15, 308.0)

den = json.loads((BRAND / 'tokens' / 'core.json').read_text())['families']['den']
INK_L, INK_D = den['inkLight'].upper(), den['inkDark'].upper()
CULPEO = next(p for p in json.loads((BRAND / 'tokens' / 'products.json').read_text()) if p['id'] == 'communications')


# ---- OKLCH (Bjorn Ottosson's matrices, sRGB D65) ---------------------------
def _lin(c):
    c /= 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _gam(c):
    c = min(1.0, max(0.0, c))
    return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


def hex_to_oklch(h):
    r, g, b = (_lin(int(h[i:i + 2], 16)) for i in (1, 3, 5))
    l, m, s = (x ** (1 / 3) for x in (
        0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
        0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
        0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b))
    L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
    bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    return L, math.hypot(a, bb), math.degrees(math.atan2(bb, a)) % 360


def oklch_to_hex(L, C, H):
    a, b = C * math.cos(math.radians(H)), C * math.sin(math.radians(H))
    l, m, s = ((L + p * a + q * b) ** 3 for p, q in (
        (0.3963377774, 0.2158037573), (-0.1055613458, -0.0638541728), (-0.0894841775, -1.2914855480)))
    rgb = (4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
           -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
           -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
    return '#' + ''.join(f'{round(_gam(c) * 255):02X}' for c in rgb)


# ---- WCAG contrast (packages/brand/src/contrast.mjs's formula) ------------
def _lum(h):
    def ch(c):
        c /= 255
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = (int(h[i:i + 2], 16) for i in (1, 3, 5))
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)


def contrast(a, b):
    x, y = sorted((_lum(a), _lum(b)), reverse=True)
    return (x + 0.05) / (y + 0.05)


def in_gamut(L, C, H):
    a, b = C * math.cos(math.radians(H)), C * math.sin(math.radians(H))
    l, m, s = ((L + p * a + q * b) ** 3 for p, q in (
        (0.3963377774, 0.2158037573), (-0.1055613458, -0.0638541728), (-0.0894841775, -1.2914855480)))
    return all(-1e-6 <= c <= 1 + 1e-6 for c in (
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s))


ACCENT, ACCENT_INK, ACCENT_DARK = (oklch_to_hex(*v) for v in (ACCENT_LCH, INK_LCH, DARK_LCH))
HUE = ACCENT_LCH[2]

# ---- the tokens: the brand registry's dormant `sechura` entry ---------------
GL, GD = den['groundLight'].upper(), den['groundDark'].upper()
TOKENS = {'light': ACCENT, 'dark': ACCENT_DARK, 'ink': ACCENT_INK, 'fill': ACCENT}
SECHURA = next(p for p in json.loads((BRAND / 'tokens' / 'products.json').read_text()) if p['id'] == 'sechura')
if {k: v.upper() for k, v in SECHURA['accent'].items()} != TOKENS:
    sys.exit(f'packages/brand/tokens/products.json has sechura {SECHURA["accent"]}, this file computes {TOKENS}: '
             'put these into products.json and run `npm run build` in packages/brand first')
print(f'accent {ACCENT} ({contrast(ACCENT, GL):.2f}:1 on the den ground, white on it {contrast("#FFFFFF", ACCENT):.2f}:1), '
      f'ink {ACCENT_INK} ({contrast(ACCENT_INK, GL):.2f}:1), dark {ACCENT_DARK} ({contrast(ACCENT_DARK, GD):.2f}:1 on the dark ground)')

# Parent fill -> (L, C) of the accent tint for the same role: the Culpeo
# head's own ramp (packages/brand/assets/den/culpeo.svg, measured in OKLCH),
# so the two newest heads share one tonal structure. Its chroma is scaled by
# the ratio of the two accents' chroma (a clear accent wears a clear head) and
# held inside sRGB at each lightness, so no facet's hue drifts.
K = ACCENT_LCH[1] / hex_to_oklch(CULPEO['accent']['light'].upper())[1]


def tint(L, C):
    C *= K
    while C > 0 and not in_gamut(L, C, HUE):
        C -= 0.0005
    return (L, C)


TINTS = {
    '#E9843A': tint(0.668, 0.081),  # face and crown: the dominant mid
    '#F7A255': DARK_LCH[:2],        # highlights: the dark-theme accent itself, as Culpeo's
    '#D66638': tint(0.595, 0.089),  # shade
    '#783822': tint(0.368, 0.076),  # inner ear
    '#B4B4B6': tint(0.904, 0.032),  # cheek
    '#DFDFE2': tint(0.945, 0.018),  # ruff
    '#2A2725': tint(0.321, 0.071),  # nose
    '#0A0908': tint(0.300, 0.060),  # eyes
}

# ---- the parent's shapes ---------------------------------------------------
TOK = re.compile(r'[MLQCAZ]|-?\d*\.?\d+')
ARGN = {'M': 2, 'L': 2, 'Q': 4, 'C': 6, 'A': 7, 'Z': 0}


def parse(d):
    toks, out, i, cmd = TOK.findall(d), [], 0, None
    while i < len(toks):
        if toks[i].isalpha():
            cmd = toks[i]
            i += 1
            if cmd == 'Z':
                out.append(('Z', []))
                continue
        n = ARGN[cmd]
        out.append((cmd, [float(x) for x in toks[i:i + n]]))
        i += n
        if cmd == 'M':
            cmd = 'L'
    return out


src = re.sub(r'<!--.*?-->', '', (BRAND / 'assets' / 'codefox' / 'fox.svg').read_text(), flags=re.S)
shapes, group = [], None
for m in re.finditer(r'<g fill="([^"]+)">|</g>|<path(?: fill="([^"]+)")? d="([^"]+)"', src, re.S):
    if m.group(1):
        group = m.group(1)
    elif m.group(0) == '</g>':
        group = None
    else:
        shapes.append(((m.group(2) or group).upper(), parse(m.group(3))))
assert len(shapes) == 16, 'the parent fox has 16 shapes'

# ---- the warp: the Sechura fox's proportions -------------------------------
CX, H = 609.0, 1160.0           # the parent's centre line and content height
EAR_BASE = 0.33                 # ears are the top third
EAR_UP, EAR_IN = 0.30, 0.08     # ears 30% taller, tips 8% nearer the centre line
JAW_IN, JAW_A, JAW_B = 0.16, 0.44, 0.85   # lower face up to 16% narrower
MUZZLE, MUZZLE_FROM = 0.12, 0.54          # muzzle 12% longer


def smooth(a, b, v):
    t = min(1.0, max(0.0, (v - a) / (b - a)))
    return t * t * (3 - 2 * t)


def warp(x, y):
    v = y / H
    ear = max(0.0, (EAR_BASE - v) / EAR_BASE)
    nx = CX + (x - CX) * (1 - EAR_IN * ear)
    ny = y - EAR_UP * max(0.0, EAR_BASE * H - y)
    nx = CX + (nx - CX) * (1 - JAW_IN * smooth(JAW_A, JAW_B, v))
    ny = ny + MUZZLE * max(0.0, y - MUZZLE_FROM * H)
    return nx, ny


def fmt(cmds):
    out = []
    for c, a in cmds:
        if c == 'Z':
            out.append('Z')
            continue
        a = list(a)
        if c == 'A':
            a[5], a[6] = warp(a[5], a[6])
            out.append('A ' + ' '.join(f'{v:.2f}' if k not in (3, 4) else str(int(v)) for k, v in enumerate(a)))
        else:
            for k in range(0, len(a), 2):
                a[k], a[k + 1] = warp(a[k], a[k + 1])
            out.append(c + ' ' + ' '.join(f'{v:.2f}' for v in a))
    return ' '.join(out)


# Ink extents: every warped point (a facet's curves stay inside their control
# hull, and the trace's corner curves are a few units deep, so this is within
# 0.2 units of Chromium's getBBox on the result).
pts = [warp(a[k], a[k + 1]) for _, cmds in shapes for c, a in cmds if c in 'MLQC' for k in range(0, len(a), 2)]
X0, X1 = min(p[0] for p in pts), max(p[0] for p in pts)
Y0, Y1 = min(p[1] for p in pts), max(p[1] for p in pts)
SIDE = max(X1 - X0, Y1 - Y0)
VB = (round((X0 + X1) / 2 - SIDE / 2, 2), round(Y0, 2), round(SIDE, 2), round(SIDE, 2))

groups = {}
for fill, cmds in shapes:
    L, C = TINTS[fill]
    groups.setdefault(oklch_to_hex(L, C, HUE), []).append(fmt(cmds))
head_body = '\n'.join(f'<g fill="{col}">' + ''.join(f'<path d="{d}"/>' for d in ds) + '</g>' for col, ds in groups.items())
HEAD = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="{VB[0]:g} {VB[1]:g} {VB[2]:g} {VB[3]:g}">
<!-- Sechura Work head (design lanes DS3 and DS4, 22 Oct 2026). The parent Codefox fox
     (packages/brand/assets/codefox/fox.svg), its 16 shapes warped to the
     Sechura fox's proportions and painted in tints of the twilight accent
     (OKLCH h {HUE:.1f}). Drawn by products/sechura/scripts/brand/identity.py. -->
{head_body}
</svg>
'''
OUT.mkdir(parents=True, exist_ok=True)
for out in (DEN, OUT):
    (out / 'sechura.svg').write_text(HEAD)
(APP / 'app' / 'icon.svg').write_text(HEAD)

# ---- the word-pair lockups (compose.py's den grammar) ----------------------
mont = Run(str(BRAND / 'scripts' / 'fonts' / 'Montserrat.ttf'), 600)
fmono = Run(str(BRAND / 'scripts' / 'fonts' / 'FragmentMono.ttf'))
SZ, BASE = 100, 100
CAP = 0.70 * SZ
MARK_H = 2.125 * CAP
MARK_GAP = 0.67 * CAP
MARK_Y = BASE - CAP / 2 - MARK_H / 2
BAND_Y0, BAND_Y1 = MARK_Y - 4, MARK_Y + MARK_H + 4

s = MARK_H / (Y1 - Y0)
head_x = -(X0 - VB[0]) * s
head_y = MARK_Y - (Y0 - VB[1]) * s
head_w = (X1 - X0) * s
shift = head_w + MARK_GAP
nm_d, nm_m = mont.outline('SECHURA', SZ, 0.067 * SZ, 0, BASE)
dz = 0.89 * SZ
de_d, de_m = fmono.outline('WORK', dz, 0.12 * dz, nm_m['ink_x'][1] + 0.5 * SZ, BASE)
W = math.ceil((shift + de_m['ink_x'][1]) * 10) / 10
VIEW = f'0 {BAND_Y0:.1f} {W:g} {BAND_Y1 - BAND_Y0:.1f}'
nested = (f'<svg x="{head_x:.2f}" y="{head_y:.2f}" width="{VB[2] * s:.2f}" height="{VB[3] * s:.2f}" '
          f'viewBox="{VB[0]:g} {VB[1]:g} {VB[2]:g} {VB[3]:g}">{head_body}</svg>')
for out, (ground, nfill, dfill) in ((o, g) for o in (DEN, OUT) for g in (('light', INK_L, ACCENT_INK), ('dark', INK_D, ACCENT_DARK))):
    (out / f'sechura-lockup-on-{ground}.svg').write_text(f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="{VIEW}">
  <!-- SECHURA WORK den lockup, {ground} grounds: the den word-pair grammar (brand.md section 5),
       drawn by products/sechura/scripts/brand/identity.py. Outlined. -->
  {nested}
  <g transform="translate({shift:.2f} 0)">
    <path fill="{nfill}" d="{nm_d}"/>
    <path fill="{dfill}" d="{de_d}"/>
  </g>
</svg>
''')

(APP / 'components' / 'brand' / 'lockup-geometry.ts').write_text(f'''// Generated by scripts/brand/identity.py: do not edit by hand.
// The SECHURA WORK lockup's geometry, so the app can draw it inline and let
// the type follow the theme (public/brand/sechura-lockup-on-*.svg are the same artwork).
export const LOCKUP = {{
  viewBox: "{VIEW}",
  aspect: {W / (BAND_Y1 - BAND_Y0):.4f},
  head: {{ x: {head_x:.2f}, y: {head_y:.2f}, size: {VB[2] * s:.2f} }},
  shift: {shift:.2f},
  name: "{nm_d}",
  descriptor: "{de_d}",
}} as const;
''')

# ---- the share card (lane CN): 1200 x 627, the den Open Graph card's layout ----
# products/web/public/og-fennec.svg's grammar on the ink canvas: two washes of
# the dark accent, the head faint on the right, a rule, the dark lockup at the
# same cap height, the byline, and a bar of the accent along the foot. The
# byline is packages/brand's outlined device, embedded as it is. The PNG is
# Chromium's rendering of the SVG; after running this script, from products/sechura:
#   npx playwright screenshot --viewport-size=1200,627 "file://$PWD/public/brand/sechura-share.svg" public/brand/sechura-share.png
CARD_W, CARD_H = 1200, 627
LOCKUP_H = 109.6  # the Fennec card's lockup height, so every den card sets its name at one size
byline = (BRAND / 'assets' / 'lockups' / 'byline-dark.svg').read_text()
by_vb = re.search(r'viewBox="([^"]+)"', byline).group(1)
by_body = re.search(r'<svg[^>]*>(.*)</svg>', byline, flags=re.S).group(1).strip()
by_w, by_h = (float(v) for v in by_vb.split()[2:])
dark_lockup = (f'{nested}\n    <g transform="translate({shift:.2f} 0)">\n      <path fill="{INK_D}" d="{nm_d}"/>\n'
               f'      <path fill="{ACCENT_DARK}" d="{de_d}"/>\n    </g>')
(OUT / 'sechura-share.svg').write_text(f'''<svg xmlns="http://www.w3.org/2000/svg" width="{CARD_W}" height="{CARD_H}" viewBox="0 0 {CARD_W} {CARD_H}">
  <!-- Sechura Work share card, 1200 x 627 (the LinkedIn feed and link-preview size), drawn by
       scripts/brand/identity.py. Outlined art only, no live text, so it renders the same anywhere.
       sechura-share.png is this card rendered by Chromium at 1200 x 627 (the command is in identity.py). -->
  <defs>
    <radialGradient id="wash" cx="0.78" cy="0.18" r="0.7">
      <stop offset="0" stop-color="{ACCENT_DARK}" stop-opacity="0.30"/>
      <stop offset="1" stop-color="{ACCENT_DARK}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="wash2" cx="0.05" cy="0.95" r="1.15">
      <stop offset="0" stop-color="{ACCENT_DARK}" stop-opacity="0.10"/>
      <stop offset="1" stop-color="{ACCENT_DARK}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="rule" x1="0" x2="1">
      <stop offset="0" stop-color="{ACCENT_DARK}" stop-opacity="0.85"/>
      <stop offset="1" stop-color="{ACCENT_DARK}" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="{CARD_W}" height="{CARD_H}" fill="{GD}"/>
  <rect width="{CARD_W}" height="{CARD_H}" fill="url(#wash)"/>
  <rect width="{CARD_W}" height="{CARD_H}" fill="url(#wash2)"/>
  <g opacity="0.07"><svg x="790" y="35" width="560" height="560" viewBox="{VB[0]:g} {VB[1]:g} {VB[2]:g} {VB[3]:g}">{head_body}</svg></g>
  <rect x="88" y="96" width="220" height="3" fill="url(#rule)"/>
  <svg x="88" y="227.7" width="{LOCKUP_H * W / (BAND_Y1 - BAND_Y0):.1f}" height="{LOCKUP_H}" viewBox="{VIEW}">
    {dark_lockup}
  </svg>
  <svg x="88" y="377.3" width="132" height="{132 * by_h / by_w:.1f}" viewBox="{by_vb}">
  {by_body}
  </svg>
  <rect x="0" y="{CARD_H - 4}" width="{CARD_W}" height="4" fill="{ACCENT_DARK}" opacity="0.9"/>
</svg>
''')
print(f'head: hue {HUE:.1f}, viewBox {VB}, {len(groups)} tints; lockup {W} wide, head ink {head_w:.1f} + gap {MARK_GAP:.1f}')
