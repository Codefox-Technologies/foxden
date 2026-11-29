"""Set-and-outline type runs for the Codefox wordmark family.

Outputs one merged SVG path per run, positioned at final lockup coordinates.
Kerning comes from the font's GPOS pair positioning (browser default), then
tracking is added between letters — matching CSS `letter-spacing` semantics
that the ruling was made under.
"""
import sys, json
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.misc.transform import Transform


def gpos_kern(font, gname_pairs):
    """Return {(gA,gB): xAdvance-delta} from GPOS PairPos lookups (fmt 1+2)."""
    out = {p: 0 for p in gname_pairs}
    if 'GPOS' not in font:
        return out
    gpos = font['GPOS'].table
    # collect lookup indices referenced by 'kern' features
    kern_lookups = set()
    if gpos.FeatureList:
        for fr in gpos.FeatureList.FeatureRecord:
            if fr.FeatureTag == 'kern':
                kern_lookups.update(fr.Feature.LookupListIndex)
    for li in sorted(kern_lookups):
        lookup = gpos.LookupList.Lookup[li]
        subtables = lookup.SubTable
        if lookup.LookupType == 9:  # extension
            subtables = [st.ExtSubTable for st in subtables]
        for st in subtables:
            if not hasattr(st, 'ValueFormat1') or not hasattr(st, 'Coverage'):
                continue
            cov = st.Coverage.glyphs
            if st.Format == 1:
                for gA, ps in zip(cov, st.PairSet):
                    for pvr in ps.PairValueRecord:
                        key = (gA, pvr.SecondGlyph)
                        if key in out and pvr.Value1 and pvr.Value1.XAdvance:
                            out[key] = pvr.Value1.XAdvance
            elif st.Format == 2:
                cd1 = st.ClassDef1.classDefs
                cd2 = st.ClassDef2.classDefs
                for key in gname_pairs:
                    gA, gB = key
                    if gA not in cov:
                        continue
                    c1 = cd1.get(gA, 0)
                    c2 = cd2.get(gB, 0)
                    try:
                        v = st.Class1Record[c1].Class2Record[c2].Value1
                    except (IndexError, AttributeError):
                        continue
                    if v and getattr(v, 'XAdvance', 0) and out[key] == 0:
                        out[key] = v.XAdvance
    return out


class Run:
    def __init__(self, ttf_path, wght=None):
        f = TTFont(ttf_path)
        if wght is not None and 'fvar' in f:
            axes = {'wght': wght}
            axes.update({a.axisTag: a.defaultValue for a in f['fvar'].axes if a.axisTag != 'wght'})
            instantiateVariableFont(f, axes, inplace=True)
        self.font = f
        self.upm = f['head'].unitsPerEm
        self.glyphset = f.getGlyphSet()
        self.cmap = f.getBestCmap()

    def gname(self, ch):
        return self.cmap[ord(ch)]

    def metrics(self, ch):
        g = self.glyphset[self.gname(ch)]
        bp = BoundsPen(self.glyphset)
        g.draw(bp)
        return g.width, bp.bounds  # advance, (xMin,yMin,xMax,yMax) in font units

    def outline(self, text, size, tracking_px, x_ink_start, baseline_y, dp=2):
        """Merged path; first glyph's ink starts at x_ink_start; returns (d, metrics)."""
        s = size / self.upm
        names = [self.gname(c) for c in text]
        pairs = list(zip(names, names[1:]))
        kerns = gpos_kern(self.font, set(pairs))
        first_lsb = self.metrics(text[0])[1][0] * s
        pen_x = x_ink_start - first_lsb
        d_parts = []
        letter_info = []
        ink_min_x = ink_max_x = None
        ink_min_y = ink_max_y = None
        for i, (ch, gn) in enumerate(zip(text, names)):
            g = self.glyphset[gn]
            adv, bounds = self.metrics(ch)
            t = Transform(1, 0, 0, 1, 0, 0).translate(pen_x, baseline_y).scale(s, -s)
            sp = SVGPathPen(self.glyphset, ntos=lambda v: f'{v:.{dp}f}'.rstrip('0').rstrip('.'))
            g.draw(TransformPen(sp, t))
            cmds = sp.getCommands()
            if cmds:
                d_parts.append(cmds)
            if bounds:
                gx0 = pen_x + bounds[0] * s
                gx1 = pen_x + bounds[2] * s
                # y flips: font yMax (bounds[3]) is the ink top on screen
                gy0 = baseline_y - bounds[3] * s
                gy1 = baseline_y - bounds[1] * s
                ink_min_x = gx0 if ink_min_x is None else min(ink_min_x, gx0)
                ink_max_x = gx1 if ink_max_x is None else max(ink_max_x, gx1)
                ink_min_y = gy0 if ink_min_y is None else min(ink_min_y, gy0)
                ink_max_y = gy1 if ink_max_y is None else max(ink_max_y, gy1)
                letter_info.append((ch, round(gx0, 2), round(gx1, 2)))
            kern = kerns.get((gn, names[i + 1]), 0) * s if i + 1 < len(names) else 0
            pen_x += adv * s + kern + (tracking_px if i + 1 < len(names) else 0)
        caps = self.font['OS/2'].sCapHeight * s
        return ' '.join(d_parts), {
            'letters': letter_info, 'ink_x': (round(ink_min_x, 2), round(ink_max_x, 2)),
            'ink_y': (round(ink_min_y, 2), round(ink_max_y, 2)),
            'cap_height_px': round(caps, 2), 'kerns_used': {f'{a}/{b}': v for (a, b), v in kerns.items() if v},
        }


if __name__ == '__main__':
    cfg = json.load(open(sys.argv[1]))
    run = Run(cfg['ttf'], cfg.get('wght'))
    d, m = run.outline(cfg['text'], cfg['size'], cfg['tracking_px'],
                       cfg['x_ink_start'], cfg['baseline_y'], cfg.get('dp', 2))
    json.dump({'d': d, 'metrics': m}, open(cfg['out'], 'w'))
    print(json.dumps(m, indent=1))
