"""Compose the wordmark vector family from fox.svg + outlined type runs.

Geometry law (brand.md section 4, ruled 6 Aug 2026): every proportion, gap and
centering measures INK extents, never viewBox slack. The parent wordmark is the
reference asset: head ink = 2.125x cap, head-to-type ink gap = 0.67x cap.
"""
import math
from pathlib import Path
import re, json, sys
sys.path.insert(0, str(Path(__file__).parent))
from typerun import Run

HERE = Path(__file__).parent
BRAND = HERE.parent

# ---- fox geometry: restored fox.svg content spans (0,0)-(1218,1160); scale to
#      lockup height 219, flush left (the -29 viewBox offset is framing only)
S = 219 / 1160
TX, TY = 0, 0

fox_src = open(f'{BRAND}/assets/codefox/fox.svg').read()
# body of fox.svg without the outer <svg> wrapper or comments
body = re.sub(r'<!--.*?-->', '', fox_src, flags=re.S)
body = re.search(r'<svg[^>]*>(.*)</svg>', body, flags=re.S).group(1)
fox_shapes = ' '.join(body.split())
fox_shapes = fox_shapes.replace('> <', '>\n    <')

wm = json.load(open(f'{HERE}/wordmark-path.json'))

WM_TEMPLATE = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1111.2 219">
  <!-- Codefox wordmark lockup, {ground} grounds. Set-and-outline per brand.md section 4:
       CODEFOX in Montserrat SemiBold (600) caps at 147.2px, letter-spacing 0.067em,
       GPOS kerning applied, outlined to paths. Fox head is assets/codefox/fox.svg
       (geometry verbatim, scaled to cap the 219-unit lockup height). -->
  <g transform="translate({tx} {ty}) scale({s})">
    {fox}
  </g>
  <path fill="{fill}" d="{d}"/>
</svg>
'''


def write_wordmark(path, ground, fill):
    svg = WM_TEMPLATE.format(ground=ground, tx=f'{TX:.4f}', ty=f'{TY:.4f}', s=f'{S:.6f}',
                             fox=fox_shapes, fill=fill, d=wm['d'])
    open(path, 'w').write(svg)
    print('wrote', path, len(svg), 'bytes')


write_wordmark(f'{BRAND}/assets/codefox/wordmark-on-ink.svg', 'ink', '#FFFFFF')
write_wordmark(f'{BRAND}/assets/codefox/wordmark-on-light.svg', 'light', '#0A0908')

# ---- byline: same glyph layout as the approved live-text device ("by" ink at
#      x=0, "Codefox" ink at x=27.30, 20px, baseline y=25) with the viewBox
#      recut per the geometry law: x hugs ink, y = ink band +- 0.06em.
#      Faces follow the display-face ruling (brand.md sections 1 + 3).
ss3 = Run(f'{HERE}/fonts/SourceSans3.ttf', 400)
sora = Run(f'{HERE}/fonts/Sora.ttf', 600)

by_d, by_m = ss3.outline('by', 20, 0, 0, 25)
cf_d, cf_m = sora.outline('Codefox', 20, 0, 27.30, 25)
pad = 0.06 * 20
y0 = math.floor((min(by_m['ink_y'][0], cf_m['ink_y'][0]) - pad) * 10) / 10
y1 = math.ceil((max(by_m['ink_y'][1], cf_m['ink_y'][1]) + pad) * 10) / 10
bw = math.ceil(cf_m['ink_x'][1] * 10) / 10
print('byline ink:', by_m['ink_x'], cf_m['ink_x'], 'band:', y0, y1, 'kerns:', cf_m['kerns_used'])

BYLINE_TEMPLATE = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 {y0} {w} {h}" width="{w}" height="{h}">
  <!-- Inline byline "by Codefox", {ground} grounds. Text outlined to paths (brand.md section 1):
       "by" Source Sans 3 Regular 20px, "Codefox" Sora 600 20px (the display face
       per the 6 Aug 2026 ruling), baseline y=25. Box hugs ink (geometry law, section 4). -->
  <path fill="{by_fill}" d="{by_d}"/>
  <path fill="#E9843A" d="{cf_d}"/>
</svg>
'''

for path, ground, by_fill in [
    (f'{BRAND}/assets/lockups/byline.svg', 'light', '#6B6257'),
    (f'{BRAND}/assets/lockups/byline-dark.svg', 'dark', '#A8A09A'),
]:
    svg = BYLINE_TEMPLATE.format(ground=ground, by_fill=by_fill, by_d=by_d, cf_d=cf_d,
                                 y0=f'{y0:g}', w=f'{bw:g}', h=f'{y1 - y0:g}')
    open(path, 'w').write(svg)
    print('wrote', path, len(svg), 'bytes')

# ---- shared lockup grammar (ruling C + den mirror + geometry law):
#      CODEFOX / species in Montserrat 600 caps @ 0.067em; layer / descriptor in
#      Fragment Mono 400 (its only weight) at 0.89x cap-to-cap, 0.12em tracking,
#      0.5em pen gap, baselines aligned. The leading mark's INK stands 2.125x cap
#      centered on the cap band; mark-ink to type-ink gap = 0.67x cap.
mont = Run(f'{HERE}/fonts/Montserrat.ttf', 600)
fmono = Run(f'{HERE}/fonts/FragmentMono.ttf')

SZ, BASE = 100, 100
CAP = 0.70 * SZ
MARK_H = 2.125 * CAP            # 148.75
MARK_GAP = 0.67 * CAP           # 46.9
CAP_MID = BASE - CAP / 2        # 65
MARK_Y = CAP_MID - MARK_H / 2   # -9.375
BAND_Y0, BAND_Y1 = MARK_Y - 4, MARK_Y + MARK_H + 4   # -13.375 .. 143.375


def embed(svg_path, ink, x_ink, y_ink, ink_h_target):
    """Nested-svg embed scaled so its INK height hits ink_h_target with ink
    top-left at (x_ink, y_ink). ink = (x0, y0, x1, y1) in master coords."""
    src = open(svg_path).read()
    vb = [float(v) for v in re.search(r'viewBox="([^"]+)"', src).group(1).split()]
    body_m = re.search(r'<svg[^>]*>(.*)</svg>', src, flags=re.S).group(1)
    s = ink_h_target / (ink[3] - ink[1])
    x = x_ink - (ink[0] - vb[0]) * s
    y = y_ink - (ink[1] - vb[1]) * s
    return (f'<svg x="{x:.2f}" y="{y:.2f}" width="{vb[2] * s:.2f}" height="{vb[3] * s:.2f}"'
            f' viewBox="{vb[0]:g} {vb[1]:g} {vb[2]:g} {vb[3]:g}">{body_m}</svg>'), (ink[2] - ink[0]) * s


# ---- machine lockups: glyph tile + CODEFOX <LAYER> (row letter: GLYPHS,
#      founder). The tile ink IS its 512 box.
cf_d, cf_m = mont.outline('CODEFOX', SZ, 0.067 * SZ, 0, BASE)
cf_end = cf_m['ink_x'][1]

MACHINE_TEMPLATE = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 {y0} {w} {h}">
  <!-- {parent} {layer} lockup, {ground} grounds (rulings 6 Aug 2026, brand.md section 4):
       glyph tile ink at 2.125x cap centered on the cap band, tile-to-type ink gap
       0.67x cap; {parent} Montserrat 600 caps at 0.067em; layer Fragment Mono 400
       caps at 0.89x cap-to-cap, 0.12em tracking, 0.5em gap, baselines aligned. Outlined. -->
  {tile}
  <g transform="translate({shift} 0)">
    <path fill="{cf_fill}" d="{cf_d}"/>
    <path fill="{ly_fill}" d="{ly_d}"/>
  </g>
</svg>
'''

for pid, layer in [('pulse', 'PULSE'), ('probe', 'PROBE'), ('protocol', 'PROTOCOL'), ('admin', 'ADMIN')]:
    parent = 'FOXDEN' if pid == 'admin' else 'CODEFOX'
    cf_d, cf_m = mont.outline(parent, SZ, 0.067 * SZ, 0, BASE)
    cf_end = cf_m['ink_x'][1]
    tile, tile_w = embed(f'{BRAND}/assets/machine/{pid}.svg', (0, 0, 512, 512), 0, MARK_Y, MARK_H)
    shift = tile_w + MARK_GAP
    ly_sz = 0.89 * SZ
    ly_d, ly_m = fmono.outline(layer, ly_sz, 0.12 * ly_sz, cf_end + 0.5 * SZ, BASE)
    w = math.ceil((shift + ly_m['ink_x'][1]) * 10) / 10
    for ground, cf_fill, ly_fill in [('ink', '#FFFFFF', '#E9843A'), ('light', '#0A0908', '#A85410')]:
        svg = MACHINE_TEMPLATE.format(y0=f'{BAND_Y0:.1f}', w=f'{w:g}', h=f'{BAND_Y1 - BAND_Y0:.1f}',
                                      parent=parent, layer=layer, ground=ground, tile=tile, shift=f'{shift:.2f}',
                                      cf_fill=cf_fill, ly_fill=ly_fill, cf_d=cf_d, ly_d=ly_d)
        open(f'{BRAND}/assets/machine/{pid}-lockup-on-{ground}.svg', 'w').write(svg)
    print(f'{pid}: lockup {w} x {BAND_Y1 - BAND_Y0:.1f}, tile+gap shift {shift:.2f}')

# ---- den word-pair lockups: species head ink leads at the same grammar.
#      Head ink bboxes measured via Chromium getBBox (master coords), cross-
#      checked against an independent audit measurement.
DEN = [
    ('fennec', 'FENNEC', 'CRM',  '#7A5C33', '#D4B183', (146.81, 187.93, 1625.52, 1556.91)),
    ('arctic', 'ARCTIC', 'MEET', '#2F5C73', '#7FB9D8', (-4.39, -1.10, 939.39, 1024.10)),
    ('corsac', 'CORSAC', 'SIGN', '#777068', '#A39A8F', (65.03, 24.58, 959.87, 986.27)),
    ('pampas', 'PAMPAS', 'FORMS', '#814839', '#DA9580', (177.71, 59.42, 846.63, 960.71)),
    ('culpeo', 'CULPEO', 'AGENT', '#704576', '#D0ACD5', (128.16, 60.78, 922.49, 924.77)),
    ('cape',   'CAPE',   'CALLS', '#60783F', '#A6BE8A', (79.55, 19.95, 944.53, 995.76)),
    # Swift's accent ink and dark accent are its v9 accent ink and rail mark too, so these two cuts are its v9 ones.
    ('swift',  'SWIFT',  'GROWTH', '#067555', '#8AE4BF', (67, 53, 982, 943)),
]
INK_L, INK_D = '#221F1A', '#F3EEE2'

DEN_TEMPLATE = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 {y0} {w} {h}">
  <!-- {name} {desc} den lockup, {ground} grounds - the machine lockup grammar mirrored
       (brand.md section 5): species head ink at 2.125x cap centered on the cap band,
       head-to-type ink gap 0.67x cap; species Montserrat 600 caps @ 0.067em,
       descriptor Fragment Mono 400 at 0.89x / 0.12em / 0.5em gap. Outlined. -->
  {head}
  <g transform="translate({shift} 0)">
    <path fill="{nfill}" d="{nm_d}"/>
    <path fill="{dfill}" d="{de_d}"/>
  </g>
</svg>
'''

for pid, name, desc, acc_ink, acc_dark, ink in DEN:
    head, head_w = embed(f'{BRAND}/assets/den/{pid}.svg', ink, 0, MARK_Y, MARK_H)
    shift = head_w + MARK_GAP
    nm_d, nm_m = mont.outline(name, SZ, 0.067 * SZ, 0, BASE)
    dz = 0.89 * SZ
    de_d, de_m = fmono.outline(desc, dz, 0.12 * dz, nm_m['ink_x'][1] + 0.5 * SZ, BASE)
    w = math.ceil((shift + de_m['ink_x'][1]) * 10) / 10
    for ground, nfill, dfill in [('light', INK_L, acc_ink), ('dark', INK_D, acc_dark)]:
        svg = DEN_TEMPLATE.format(y0=f'{BAND_Y0:.1f}', w=f'{w:g}', h=f'{BAND_Y1 - BAND_Y0:.1f}',
                                  name=name, desc=desc, ground=ground, head=head,
                                  shift=f'{shift:.2f}', nfill=nfill, dfill=dfill,
                                  nm_d=nm_d, de_d=de_d)
        open(f'{BRAND}/assets/den/{pid}-lockup-on-{ground}.svg', 'w').write(svg)
    print(f'{pid}: lockup {w}, head ink w {head_w:.1f} + gap {MARK_GAP:.1f}')
