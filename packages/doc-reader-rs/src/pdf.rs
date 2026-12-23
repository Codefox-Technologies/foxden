//! A PDF's text, with `pdf-extract` (pure Rust, over `lopdf`) in place of PDF.js.
//!
//! The text is laid out as PDF.js's text content is read by the Node reader: PDF.js's own item builder ported glyph
//! by glyph (`Layout`), its ligatures unfolded, pages joined by a line break, then unpdf's `normalizeMergedText` (a
//! whitespace run becomes one space, spaces around a line break go, at most one blank line). That normalisation is
//! applied as the text is written, so the character ceiling stops the reading itself: a page of a million glyphs is
//! not laid out past the cap. Two forms `pdf-extract` misreads are rewritten in the loaded document first (`repair`).
//!
//! What still differs: `lopdf` reads every number as a 32-bit float and `pdf-extract` multiplies the matrices in
//! another order, so a gap PDF.js measures as exactly its threshold (letters spaced by a tenth of their size) can
//! fall on the other side of it here; and a page's items, which `pdfPages` joins with a space, end where PDF.js
//! ends them only where the glyphs or a form's text show it (not at marked content, a change of font at the same
//! size, or a form that shows no text, which `pdf-extract` does not report); and turned text under a CTM that scales its axes unevenly measures its
//! gaps on another scale, as does a text object begun with `Td` that runs on from a scaled one (`Layout`).

use pdf_extract::{Document, MediaBox, OutputDev, OutputError, Transform};
use unicode_normalization::UnicodeNormalization;

use crate::utf16;

/// PDF.js's `normalizeUnicode`, which its text content goes through: ligatures and a few compatibility characters
/// in NFKC ("\u{fb01}" is "fi"), and the long-s-t ligature as "\u{17f}t".
fn pdfjs_normalized(glyph: &str) -> std::borrow::Cow<'_, str> {
    fn listed(c: char) -> bool {
        matches!(c as u32,
            0x00a0 | 0x00b5 | 0x037e | 0x0eb3 | 0x2000..=0x200a | 0x202f | 0x2126 | 0xfb00..=0xfb04 | 0xfb06 | 0xfb20..=0xfb36
            | 0xfb38..=0xfb3c | 0xfb3e | 0xfb40 | 0xfb41 | 0xfb43 | 0xfb44 | 0xfb46..=0xfba1 | 0xfba4..=0xfba9 | 0xfbae..=0xfbb1
            | 0xfbd3..=0xfbdc | 0xfbde..=0xfbe7 | 0xfbea..=0xfbf8 | 0xfbfc | 0xfbfd | 0xfc00..=0xfc5d | 0xfc64..=0xfcf1
            | 0xfcf5..=0xfd3d | 0xfd88 | 0xfdf4 | 0xfdfa | 0xfdfb | 0xfe71 | 0xfe77 | 0xfe79 | 0xfe7b | 0xfe7d)
    }
    if !glyph.chars().any(|c| listed(c) || c == '\u{fb05}') {
        return std::borrow::Cow::Borrowed(glyph);
    }
    let mut out = String::new();
    for c in glyph.chars() {
        if c == '\u{fb05}' {
            out.push_str("\u{17f}t");
        } else if listed(c) {
            out.extend(std::iter::once(c).nfkc());
        } else {
            out.push(c);
        }
    }
    std::borrow::Cow::Owned(out)
}

/// unpdf's `normalizeMergedText`, one character at a time.
struct Normalized {
    out: String,
    units: usize,
    cap: usize,
    spaces: bool,
    breaks: usize,
}

impl Normalized {
    fn push(&mut self, c: char) {
        if c == '\n' {
            self.breaks += 1;
            return;
        }
        if utf16::is_space(c) {
            self.spaces = true;
            return;
        }
        self.flush();
        self.out.push(c);
        self.units += c.len_utf16();
    }
    fn flush(&mut self) {
        if self.breaks > 0 {
            let n = self.breaks.min(2);
            self.out.extend(std::iter::repeat_n('\n', n));
            self.units += n;
        } else if self.spaces {
            self.out.push(' ');
            self.units += 1;
        }
        self.breaks = 0;
        self.spaces = false;
    }
}

/// One page's text as `extractPdfPages` joins PDF.js's items: a space between two items, a line break after one
/// that ends its line.
struct Joined {
    text: String,
    units: usize,
    separator: char,
    /// The item being built.
    item: String,
}

impl Joined {
    fn emit(&mut self, eol: bool) {
        if !self.text.is_empty() {
            self.text.push(self.separator);
            self.units += 1;
        }
        self.units += utf16::len(&self.item);
        self.text.push_str(&self.item);
        self.item.clear();
        self.separator = if eol { '\n' } else { ' ' };
    }
}

/// Where the text goes: normalised and capped (`text`), or one page's items joined (`pages`).
enum Into {
    Normalized(Normalized),
    Items(Joined),
}

/// The JavaScript character classes PDF.js's `getCharUnicodeCategory` tests a glyph's text with,
/// `/^(\s)|(\p{Mn})|(\p{Cf})$/u`: which alternative matches first, scanning from the start.
#[derive(PartialEq)]
enum Category {
    Whitespace,
    ZeroWidthDiacritic,
    InvisibleFormatMark,
    Other,
}

fn is_format(c: char) -> bool {
    matches!(c as u32,
        0x00ad | 0x0600..=0x0605 | 0x061c | 0x06dd | 0x070f | 0x0890 | 0x0891 | 0x08e2 | 0x180e | 0x200b..=0x200f
        | 0x202a..=0x202e | 0x2060..=0x2064 | 0x2066..=0x206f | 0xfeff | 0xfff9..=0xfffb | 0x110bd | 0x110cd
        | 0x13430..=0x1343f | 0x1bca0..=0x1bca3 | 0x1d173..=0x1d17a | 0xe0001 | 0xe0020..=0xe007f)
}

/// JavaScript's `\p{Mn}` (Unicode 17, as Node 22 has it): the nonspacing marks only, not the spacing (`Mc`, a
/// Devanagari vowel sign) or enclosing (`Me`) ones, which PDF.js lays out as glyphs of their own.
fn is_nonspacing_mark(c: char) -> bool {
    #[rustfmt::skip]
    const MN: &[(u32, u32)] = &[
    (0x300, 0x36f), (0x483, 0x487), (0x591, 0x5bd), (0x5bf, 0x5bf), (0x5c1, 0x5c2), (0x5c4, 0x5c5), (0x5c7, 0x5c7),
    (0x610, 0x61a), (0x64b, 0x65f), (0x670, 0x670), (0x6d6, 0x6dc), (0x6df, 0x6e4), (0x6e7, 0x6e8), (0x6ea, 0x6ed),
    (0x711, 0x711), (0x730, 0x74a), (0x7a6, 0x7b0), (0x7eb, 0x7f3), (0x7fd, 0x7fd), (0x816, 0x819), (0x81b, 0x823),
    (0x825, 0x827), (0x829, 0x82d), (0x859, 0x85b), (0x897, 0x89f), (0x8ca, 0x8e1), (0x8e3, 0x902), (0x93a, 0x93a),
    (0x93c, 0x93c), (0x941, 0x948), (0x94d, 0x94d), (0x951, 0x957), (0x962, 0x963), (0x981, 0x981), (0x9bc, 0x9bc),
    (0x9c1, 0x9c4), (0x9cd, 0x9cd), (0x9e2, 0x9e3), (0x9fe, 0x9fe), (0xa01, 0xa02), (0xa3c, 0xa3c), (0xa41, 0xa42),
    (0xa47, 0xa48), (0xa4b, 0xa4d), (0xa51, 0xa51), (0xa70, 0xa71), (0xa75, 0xa75), (0xa81, 0xa82), (0xabc, 0xabc),
    (0xac1, 0xac5), (0xac7, 0xac8), (0xacd, 0xacd), (0xae2, 0xae3), (0xafa, 0xaff), (0xb01, 0xb01), (0xb3c, 0xb3c),
    (0xb3f, 0xb3f), (0xb41, 0xb44), (0xb4d, 0xb4d), (0xb55, 0xb56), (0xb62, 0xb63), (0xb82, 0xb82), (0xbc0, 0xbc0),
    (0xbcd, 0xbcd), (0xc00, 0xc00), (0xc04, 0xc04), (0xc3c, 0xc3c), (0xc3e, 0xc40), (0xc46, 0xc48), (0xc4a, 0xc4d),
    (0xc55, 0xc56), (0xc62, 0xc63), (0xc81, 0xc81), (0xcbc, 0xcbc), (0xcbf, 0xcbf), (0xcc6, 0xcc6), (0xccc, 0xccd),
    (0xce2, 0xce3), (0xd00, 0xd01), (0xd3b, 0xd3c), (0xd41, 0xd44), (0xd4d, 0xd4d), (0xd62, 0xd63), (0xd81, 0xd81),
    (0xdca, 0xdca), (0xdd2, 0xdd4), (0xdd6, 0xdd6), (0xe31, 0xe31), (0xe34, 0xe3a), (0xe47, 0xe4e), (0xeb1, 0xeb1),
    (0xeb4, 0xebc), (0xec8, 0xece), (0xf18, 0xf19), (0xf35, 0xf35), (0xf37, 0xf37), (0xf39, 0xf39), (0xf71, 0xf7e),
    (0xf80, 0xf84), (0xf86, 0xf87), (0xf8d, 0xf97), (0xf99, 0xfbc), (0xfc6, 0xfc6), (0x102d, 0x1030),
    (0x1032, 0x1037), (0x1039, 0x103a), (0x103d, 0x103e), (0x1058, 0x1059), (0x105e, 0x1060), (0x1071, 0x1074),
    (0x1082, 0x1082), (0x1085, 0x1086), (0x108d, 0x108d), (0x109d, 0x109d), (0x135d, 0x135f), (0x1712, 0x1714),
    (0x1732, 0x1733), (0x1752, 0x1753), (0x1772, 0x1773), (0x17b4, 0x17b5), (0x17b7, 0x17bd), (0x17c6, 0x17c6),
    (0x17c9, 0x17d3), (0x17dd, 0x17dd), (0x180b, 0x180d), (0x180f, 0x180f), (0x1885, 0x1886), (0x18a9, 0x18a9),
    (0x1920, 0x1922), (0x1927, 0x1928), (0x1932, 0x1932), (0x1939, 0x193b), (0x1a17, 0x1a18), (0x1a1b, 0x1a1b),
    (0x1a56, 0x1a56), (0x1a58, 0x1a5e), (0x1a60, 0x1a60), (0x1a62, 0x1a62), (0x1a65, 0x1a6c), (0x1a73, 0x1a7c),
    (0x1a7f, 0x1a7f), (0x1ab0, 0x1abd), (0x1abf, 0x1add), (0x1ae0, 0x1aeb), (0x1b00, 0x1b03), (0x1b34, 0x1b34),
    (0x1b36, 0x1b3a), (0x1b3c, 0x1b3c), (0x1b42, 0x1b42), (0x1b6b, 0x1b73), (0x1b80, 0x1b81), (0x1ba2, 0x1ba5),
    (0x1ba8, 0x1ba9), (0x1bab, 0x1bad), (0x1be6, 0x1be6), (0x1be8, 0x1be9), (0x1bed, 0x1bed), (0x1bef, 0x1bf1),
    (0x1c2c, 0x1c33), (0x1c36, 0x1c37), (0x1cd0, 0x1cd2), (0x1cd4, 0x1ce0), (0x1ce2, 0x1ce8), (0x1ced, 0x1ced),
    (0x1cf4, 0x1cf4), (0x1cf8, 0x1cf9), (0x1dc0, 0x1dff), (0x20d0, 0x20dc), (0x20e1, 0x20e1), (0x20e5, 0x20f0),
    (0x2cef, 0x2cf1), (0x2d7f, 0x2d7f), (0x2de0, 0x2dff), (0x302a, 0x302d), (0x3099, 0x309a), (0xa66f, 0xa66f),
    (0xa674, 0xa67d), (0xa69e, 0xa69f), (0xa6f0, 0xa6f1), (0xa802, 0xa802), (0xa806, 0xa806), (0xa80b, 0xa80b),
    (0xa825, 0xa826), (0xa82c, 0xa82c), (0xa8c4, 0xa8c5), (0xa8e0, 0xa8f1), (0xa8ff, 0xa8ff), (0xa926, 0xa92d),
    (0xa947, 0xa951), (0xa980, 0xa982), (0xa9b3, 0xa9b3), (0xa9b6, 0xa9b9), (0xa9bc, 0xa9bd), (0xa9e5, 0xa9e5),
    (0xaa29, 0xaa2e), (0xaa31, 0xaa32), (0xaa35, 0xaa36), (0xaa43, 0xaa43), (0xaa4c, 0xaa4c), (0xaa7c, 0xaa7c),
    (0xaab0, 0xaab0), (0xaab2, 0xaab4), (0xaab7, 0xaab8), (0xaabe, 0xaabf), (0xaac1, 0xaac1), (0xaaec, 0xaaed),
    (0xaaf6, 0xaaf6), (0xabe5, 0xabe5), (0xabe8, 0xabe8), (0xabed, 0xabed), (0xfb1e, 0xfb1e), (0xfe00, 0xfe0f),
    (0xfe20, 0xfe2f), (0x101fd, 0x101fd), (0x102e0, 0x102e0), (0x10376, 0x1037a), (0x10a01, 0x10a03),
    (0x10a05, 0x10a06), (0x10a0c, 0x10a0f), (0x10a38, 0x10a3a), (0x10a3f, 0x10a3f), (0x10ae5, 0x10ae6),
    (0x10d24, 0x10d27), (0x10d69, 0x10d6d), (0x10eab, 0x10eac), (0x10efa, 0x10eff), (0x10f46, 0x10f50),
    (0x10f82, 0x10f85), (0x11001, 0x11001), (0x11038, 0x11046), (0x11070, 0x11070), (0x11073, 0x11074),
    (0x1107f, 0x11081), (0x110b3, 0x110b6), (0x110b9, 0x110ba), (0x110c2, 0x110c2), (0x11100, 0x11102),
    (0x11127, 0x1112b), (0x1112d, 0x11134), (0x11173, 0x11173), (0x11180, 0x11181), (0x111b6, 0x111be),
    (0x111c9, 0x111cc), (0x111cf, 0x111cf), (0x1122f, 0x11231), (0x11234, 0x11234), (0x11236, 0x11237),
    (0x1123e, 0x1123e), (0x11241, 0x11241), (0x112df, 0x112df), (0x112e3, 0x112ea), (0x11300, 0x11301),
    (0x1133b, 0x1133c), (0x11340, 0x11340), (0x11366, 0x1136c), (0x11370, 0x11374), (0x113bb, 0x113c0),
    (0x113ce, 0x113ce), (0x113d0, 0x113d0), (0x113d2, 0x113d2), (0x113e1, 0x113e2), (0x11438, 0x1143f),
    (0x11442, 0x11444), (0x11446, 0x11446), (0x1145e, 0x1145e), (0x114b3, 0x114b8), (0x114ba, 0x114ba),
    (0x114bf, 0x114c0), (0x114c2, 0x114c3), (0x115b2, 0x115b5), (0x115bc, 0x115bd), (0x115bf, 0x115c0),
    (0x115dc, 0x115dd), (0x11633, 0x1163a), (0x1163d, 0x1163d), (0x1163f, 0x11640), (0x116ab, 0x116ab),
    (0x116ad, 0x116ad), (0x116b0, 0x116b5), (0x116b7, 0x116b7), (0x1171d, 0x1171d), (0x1171f, 0x1171f),
    (0x11722, 0x11725), (0x11727, 0x1172b), (0x1182f, 0x11837), (0x11839, 0x1183a), (0x1193b, 0x1193c),
    (0x1193e, 0x1193e), (0x11943, 0x11943), (0x119d4, 0x119d7), (0x119da, 0x119db), (0x119e0, 0x119e0),
    (0x11a01, 0x11a0a), (0x11a33, 0x11a38), (0x11a3b, 0x11a3e), (0x11a47, 0x11a47), (0x11a51, 0x11a56),
    (0x11a59, 0x11a5b), (0x11a8a, 0x11a96), (0x11a98, 0x11a99), (0x11b60, 0x11b60), (0x11b62, 0x11b64),
    (0x11b66, 0x11b66), (0x11c30, 0x11c36), (0x11c38, 0x11c3d), (0x11c3f, 0x11c3f), (0x11c92, 0x11ca7),
    (0x11caa, 0x11cb0), (0x11cb2, 0x11cb3), (0x11cb5, 0x11cb6), (0x11d31, 0x11d36), (0x11d3a, 0x11d3a),
    (0x11d3c, 0x11d3d), (0x11d3f, 0x11d45), (0x11d47, 0x11d47), (0x11d90, 0x11d91), (0x11d95, 0x11d95),
    (0x11d97, 0x11d97), (0x11ef3, 0x11ef4), (0x11f00, 0x11f01), (0x11f36, 0x11f3a), (0x11f40, 0x11f40),
    (0x11f42, 0x11f42), (0x11f5a, 0x11f5a), (0x13440, 0x13440), (0x13447, 0x13455), (0x1611e, 0x16129),
    (0x1612d, 0x1612f), (0x16af0, 0x16af4), (0x16b30, 0x16b36), (0x16f4f, 0x16f4f), (0x16f8f, 0x16f92),
    (0x16fe4, 0x16fe4), (0x1bc9d, 0x1bc9e), (0x1cf00, 0x1cf2d), (0x1cf30, 0x1cf46), (0x1d167, 0x1d169),
    (0x1d17b, 0x1d182), (0x1d185, 0x1d18b), (0x1d1aa, 0x1d1ad), (0x1d242, 0x1d244), (0x1da00, 0x1da36),
    (0x1da3b, 0x1da6c), (0x1da75, 0x1da75), (0x1da84, 0x1da84), (0x1da9b, 0x1da9f), (0x1daa1, 0x1daaf),
    (0x1e000, 0x1e006), (0x1e008, 0x1e018), (0x1e01b, 0x1e021), (0x1e023, 0x1e024), (0x1e026, 0x1e02a),
    (0x1e08f, 0x1e08f), (0x1e130, 0x1e136), (0x1e2ae, 0x1e2ae), (0x1e2ec, 0x1e2ef), (0x1e4ec, 0x1e4ef),
    (0x1e5ee, 0x1e5ef), (0x1e6e3, 0x1e6e3), (0x1e6e6, 0x1e6e6), (0x1e6ee, 0x1e6ef), (0x1e6f5, 0x1e6f5),
    (0x1e8d0, 0x1e8d6), (0x1e944, 0x1e94a), (0xe0100, 0xe01ef),
    ];
    let c = c as u32;
    MN.binary_search_by(|&(lo, hi)| {
        if hi < c {
            std::cmp::Ordering::Less
        } else if lo > c {
            std::cmp::Ordering::Greater
        } else {
            std::cmp::Ordering::Equal
        }
    })
    .is_ok()
}

fn category(glyph: &str) -> Category {
    let last = glyph.chars().count().saturating_sub(1);
    for (i, c) in glyph.chars().enumerate() {
        if i == 0 && utf16::is_space(c) {
            return Category::Whitespace;
        }
        if is_nonspacing_mark(c) {
            return Category::ZeroWidthDiacritic;
        }
        if i == last && is_format(c) {
            return Category::InvisibleFormatMark;
        }
    }
    Category::Other
}

/// PDF.js's text-content builder (`getTextContent` in its evaluator), glyph by glyph: the same items, the same
/// spaces (a whitespace glyph remembered and written before the next glyph, a gap past a tenth of the font size
/// between glyphs, a whitespace item past six tenths of it or after a remembered space) and the same line breaks (a
/// move back past a fifth of the font size and half the line's height, or any vertical move past its height),
/// measured as it measures them: horizontal gaps in unscaled text space against the font size, vertical ones in
/// user space against the item's height, glyphs outside the page's view left out. The text space's scale is taken
/// when an item starts and again after the text matrix is set or moved within one: the
/// length of the rendering matrix's first row without the horizontal scaling (`Tz`), which `pdf-extract` folds into
/// it (on a page that sets one, `strings` holds its value for each string shown, in order: `page_strings`). PDF.js
/// multiplies the lengths of the CTM's and the text matrix's first rows instead, which `pdf-extract` does not report
/// apart; the two agree unless the text is turned under a CTM that scales its axes unevenly. PDF.js takes it again
/// only at a `Tm` (`updateAdvanceScale`), and `pdf-extract` ends a line alike at `Tm`, `Td`, `TD` and `T*`; the two
/// agree except where a new text object (`BT`, the text matrix back to identity) then moves with `Td` while an item
/// runs on from the last one, where PDF.js keeps the old scale. The text rise is not given per glyph, so a vertical
/// move is read as if it were 0.
struct Layout<'a> {
    into: Into,
    /// The document and the page being read, for `page_strings` when a page turns out to need it.
    source: Option<(&'a Document, pdf_extract::ObjectId)>,
    /// The page's view (its crop box within its media box): a glyph starting outside it is not text.
    view: [f64; 4],
    /// Where the last glyph with a width ended, and its transform's linear part.
    prev: Option<[f64; 6]>,
    /// The current item: started, holding no text yet, its advance (`width` since its text space's scale last
    /// changed, `total` before that), the height and font size it was started with and its text space's scale.
    started: bool,
    empty: bool,
    width: f64,
    total: f64,
    height: f64,
    font_size: f64,
    scale: f64,
    /// The font size of the last glyph: an item ends where it changes.
    last_font_size: f64,
    /// What `page_strings` found of each string the page shows, once read (`read`); how many strings have begun; the
    /// current one's horizontal scaling.
    strings: Option<Vec<Shown>>,
    read: bool,
    shown: usize,
    horizontal: f64,
    /// The text matrix was set (or moved) since the last glyph: the scale is taken again, and the drift is gone.
    moved: bool,
    /// The glyph state of each text a form interrupted, to take back when the form ends (`Shown::leave`).
    forms: Vec<Saved>,
    /// How far past PDF.js's place `pdf-extract` has put the text object's glyphs: the widths of the marks shown
    /// since its text matrix was last set or moved, which PDF.js does not move on by. Gone when the text matrix is
    /// set or moved (`moved`) and at a new text object (`Shown::fresh`, which `pdf-extract` does not report: the
    /// page's strings are read for it once a mark has moved anything); kept with the rest of the glyph state while a
    /// form draws (`forms`).
    drift: (f64, f64),
    /// Whether each of the last two glyphs was whitespace (`saveLastChar`'s ring), and which slot is next.
    spaces: [bool; 2],
    next: usize,
    full: bool,
}

impl Layout<'_> {
    fn put(&mut self, s: &str) -> Result<(), OutputError> {
        match &mut self.into {
            Into::Normalized(n) => {
                s.chars().for_each(|c| n.push(c));
                if n.units > n.cap {
                    self.full = true;
                    return Err(OutputError::FormatError(std::fmt::Error));
                }
            }
            Into::Items(j) => j.item.push_str(s),
        }
        Ok(())
    }
    /// A form begins: the text it interrupts ends its item (PDF.js's `paintXObject`) and keeps its glyph state, and
    /// the form starts from none.
    fn enter_form(&mut self) {
        self.flush();
        self.forms.push(Saved {
            prev: self.prev.take(),
            width: self.width,
            total: self.total,
            height: self.height,
            font_size: self.font_size,
            scale: self.scale,
            last_font_size: self.last_font_size,
            spaces: self.spaces,
            next: self.next,
            drift: self.drift,
        });
        self.width = 0.0;
        self.total = 0.0;
        self.last_font_size = f64::NAN;
        self.reset_spaces();
        self.drift = (0.0, 0.0);
    }
    /// A form ends: its last item ends, and the text it interrupted takes its glyph state back.
    fn leave_form(&mut self) {
        self.flush();
        let Some(saved) = self.forms.pop() else { return };
        self.prev = saved.prev;
        self.width = saved.width;
        self.total = saved.total;
        self.height = saved.height;
        self.font_size = saved.font_size;
        self.scale = saved.scale;
        self.last_font_size = saved.last_font_size;
        self.spaces = saved.spaces;
        self.next = saved.next;
        self.drift = saved.drift;
    }
    /// The text space's scale: the length of the rendering matrix's first row without the horizontal scaling.
    /// Where that scaling is 0 nothing advances, and the second row's length stands in.
    fn scale_of(&self, trm: &Transform) -> f64 {
        if self.horizontal != 0.0 {
            trm.m11.hypot(trm.m12) / self.horizontal.abs()
        } else {
            trm.m21.hypot(trm.m22)
        }
    }
    /// `flushTextContentItem`.
    fn flush(&mut self) {
        if !self.started {
            return;
        }
        self.total += self.width * self.scale;
        if let Into::Items(j) = &mut self.into {
            j.emit(false);
        }
        self.started = false;
        self.empty = true;
    }
    /// `pushWhitespace`: an item of one space.
    fn whitespace(&mut self) -> Result<(), OutputError> {
        match &mut self.into {
            Into::Items(j) => {
                j.item.push(' ');
                j.emit(false);
                Ok(())
            }
            Into::Normalized(_) => self.put(" "),
        }
    }
    /// `appendEOL`.
    fn end_of_line(&mut self) -> Result<(), OutputError> {
        self.reset_spaces();
        match &mut self.into {
            Into::Items(j) => {
                j.emit(true);
                if self.started {
                    self.total += self.width * self.scale;
                    self.started = false;
                    self.empty = true;
                }
                Ok(())
            }
            Into::Normalized(_) => {
                if self.started {
                    self.flush();
                }
                self.put("\n")
            }
        }
    }
    fn reset_spaces(&mut self) {
        self.spaces = [true, true];
        self.next = 0;
    }
    /// `saveLastChar`: true when a space is owed before this glyph (the one before it was whitespace, the one
    /// before that was not).
    fn save_last(&mut self, space: bool) -> bool {
        let other = (self.next + 1) % 2;
        let owed = !self.spaces[self.next] && self.spaces[other];
        self.spaces[self.next] = space;
        self.next = other;
        owed && !space
    }
    fn space_owed(&self) -> bool {
        !self.spaces[self.next] && self.spaces[(self.next + 1) % 2]
    }
    /// `addFakeSpaces`: true when the gap was written as a whitespace item.
    fn fake_spaces(&mut self, gap: f64, sign: f64) -> Result<bool, OutputError> {
        if sign * 0.102 * self.font_size <= gap && gap <= sign * 0.6 * self.font_size {
            if self.started {
                self.reset_spaces();
                self.put(" ")?;
                self.empty = false;
            }
            return Ok(false);
        }
        self.flush();
        self.reset_spaces();
        self.whitespace()?;
        Ok(true)
    }
    /// `compareWithLastPosition` for horizontal text: false when the glyph is outside the view.
    fn compare(&mut self, t: &[f64; 6], advance: f64) -> Result<bool, OutputError> {
        let (mut n, mut r) = (t[4], t[5]);
        if n + advance < self.view[0] || n > self.view[2] || r < self.view[1] || r > self.view[3] {
            return Ok(false);
        }
        let Some(prev) = self.prev else { return Ok(true) };
        let (mut i, mut a) = (prev[4], prev[5]);
        if i == n && a == r {
            return Ok(true);
        }
        let angle = if t[0] != 0.0 && t[1] == 0.0 && t[2] == 0.0 {
            if t[0] > 0.0 {
                0
            } else {
                180
            }
        } else if t[1] != 0.0 && t[0] == 0.0 && t[3] == 0.0 {
            if t[1] > 0.0 {
                90
            } else {
                270
            }
        } else {
            -1
        };
        match angle {
            0 => {}
            90 => {
                (n, r, i, a) = (r, n, a, i);
            }
            180 => {
                (n, r, i, a) = (-n, -r, -i, -a);
            }
            270 => {
                (n, r, i, a) = (-r, -n, -a, -i);
            }
            _ => {
                let inverse = |x: f64, y: f64, m: &[f64; 6]| {
                    let h = m[0].hypot(m[1]);
                    ((m[0] * x + m[1] * y) / h, (m[2] * x + m[3] * y) / h)
                };
                (n, r) = inverse(n, r, t);
                (i, a) = inverse(i, a, &prev);
            }
        }
        let gap = (n - i) / self.scale;
        let dy = r - a;
        let width = if self.width != 0.0 { self.width } else { self.total };
        let sign = if width > 0.0 {
            1.0
        } else if width < 0.0 {
            -1.0
        } else {
            0.0
        };
        if gap < sign * -0.2 * self.font_size {
            if dy.abs() > 0.5 * self.height {
                self.end_of_line()?;
            } else {
                self.reset_spaces();
                self.flush();
            }
            return Ok(true);
        }
        if dy.abs() > self.height {
            self.end_of_line()?;
            return Ok(true);
        }
        if gap <= sign * 0.03 * self.font_size {
            self.reset_spaces();
        }
        if gap <= sign * 0.102 * self.font_size {
            if self.space_owed() {
                self.reset_spaces();
                self.flush();
                self.whitespace()?;
            } else {
                self.width += gap;
            }
        } else if !self.fake_spaces(gap, sign)? {
            if self.empty {
                self.reset_spaces();
                self.whitespace()?;
            } else {
                self.width += gap;
            }
        }
        if dy.abs() > self.height * 0.25 {
            self.flush();
        }
        Ok(true)
    }
}

impl OutputDev for Layout<'_> {
    fn begin_page(&mut self, _: u32, _: &MediaBox, _: Option<(f64, f64, f64, f64)>) -> Result<(), OutputError> {
        self.prev = None;
        self.started = false;
        self.empty = true;
        self.width = 0.0;
        self.total = 0.0;
        self.reset_spaces();
        self.shown = 0;
        self.horizontal = 1.0;
        self.drift = (0.0, 0.0);
        self.forms.clear();
        Ok(())
    }
    fn end_page(&mut self) -> Result<(), OutputError> {
        self.flush();
        Ok(())
    }
    fn output_character(&mut self, trm: &Transform, width: f64, _: f64, font_size: f64, ch: &str) -> Result<(), OutputError> {
        // The drift goes with a set or moved text matrix, taken here rather than at `end_line`: a form's own `Td`
        // comes before the `begin_word` that keeps the text it interrupts (`enter_form`).
        let moved = std::mem::take(&mut self.moved);
        if moved {
            self.drift = (0.0, 0.0);
        }
        // PDF.js's text transform: the rendering matrix with the font size in it.
        let t = [
            font_size * trm.m11,
            font_size * trm.m12,
            font_size * trm.m21,
            font_size * trm.m22,
            trm.m31 - self.drift.0,
            trm.m32 - self.drift.1,
        ];
        if font_size != self.last_font_size {
            self.flush();
            self.last_font_size = font_size;
        }
        if moved && self.started {
            let scale = self.scale_of(trm);
            if scale != self.scale {
                self.total += self.width * self.scale;
                self.width = 0.0;
                self.scale = scale;
            }
        }
        let category = category(ch);
        match category {
            Category::InvisibleFormatMark => return Ok(()),
            Category::Whitespace => {
                self.save_last(true);
                return Ok(());
            }
            _ => {}
        }
        let mut advance = width * font_size;
        if category != Category::ZeroWidthDiacritic && !self.compare(&t, advance)? {
            return Ok(());
        }
        if !self.started {
            self.started = true;
            self.empty = true;
            self.width = 0.0;
            self.total = 0.0;
            self.height = t[2].hypot(t[3]);
            self.font_size = font_size;
            self.scale = self.scale_of(trm);
        }
        if category == Category::ZeroWidthDiacritic {
            // `pdf-extract` moves the text matrix on by a mark's own width, PDF.js by none: what follows on the line
            // is placed back by that much, where PDF.js has it.
            self.drift.0 += advance * trm.m11;
            self.drift.1 += advance * trm.m12;
            if advance != 0.0 && !self.read {
                self.read = true;
                self.strings = self.source.and_then(|(doc, page)| page_strings(doc, page));
            }
            advance = 0.0;
        }
        self.width += advance * self.horizontal;
        if advance != 0.0 {
            let mut end = t;
            end[4] += advance * trm.m11;
            end[5] += advance * trm.m12;
            self.prev = Some(end);
        }
        if self.save_last(false) {
            self.put(" ")?;
        }
        self.put(&pdfjs_normalized(ch))?;
        self.empty = false;
        Ok(())
    }
    /// `pdf-extract` begins a word for each string it shows.
    fn begin_word(&mut self) -> Result<(), OutputError> {
        if self.strings.is_some() {
            // Past what `page_strings` read the scaling is 100%. It does not read forms deeper than `FORM_DEPTH`,
            // where `pdf-extract` does: past 32 nested forms each string's entry is approximate.
            let (scaling, fresh, leave, enter, moved) = match self.strings.as_ref().and_then(|s| s.get(self.shown)) {
                Some(s) => (s.scaling, s.fresh, s.leave, s.enter, s.moved),
                None => (1.0, false, 0, 0, self.moved),
            };
            for _ in 0..leave {
                self.leave_form();
            }
            for _ in 0..enter {
                self.enter_form();
            }
            self.horizontal = scaling;
            // The string's own stream's moves, not a form's before its first string or after its last.
            self.moved = moved;
            if fresh {
                self.drift = (0.0, 0.0);
            }
        }
        self.shown += 1;
        Ok(())
    }
    fn end_word(&mut self) -> Result<(), OutputError> {
        Ok(())
    }
    /// `pdf-extract` ends a line where the text matrix is set or moved (`Tm`, `Td`, `TD`, `T*`).
    fn end_line(&mut self) -> Result<(), OutputError> {
        // Once the page's strings are read, each says whether its own stream moved (`Shown::moved`).
        self.moved = true;
        Ok(())
    }
}

fn layout<'a>(into: Into) -> Layout<'a> {
    Layout {
        into,
        source: None,
        // Set for each page before it is read (`view`).
        view: [0.0; 4],
        prev: None,
        started: false,
        empty: true,
        width: 0.0,
        total: 0.0,
        height: 0.0,
        font_size: 0.0,
        scale: 1.0,
        last_font_size: f64::NAN,
        strings: None,
        read: false,
        shown: 0,
        horizontal: 1.0,
        moved: false,
        forms: Vec::new(),
        drift: (0.0, 0.0),
        spaces: [true, true],
        next: 0,
        full: false,
    }
}

/// A page's view as PDF.js takes it: its crop box within its media box (both inherited, each corner pair put in
/// order, a box without area refused), the media box where there is no crop box or the two do not overlap in an
/// area, US Letter where there is no media box.
fn view(doc: &Document, page: pdf_extract::ObjectId) -> [f64; 4] {
    let boxed = |key: &[u8]| -> Option<[f64; 4]> {
        let numbers = deref(doc, inherited(doc, page, key)?)
            .as_array()
            .ok()?
            .iter()
            .map(|o| deref(doc, o).as_float().ok().map(f64::from))
            .collect::<Option<Vec<f64>>>()?;
        let [x0, y0, x1, y1] = numbers[..] else { return None };
        let b = [x0.min(x1), y0.min(y1), x0.max(x1), y0.max(y1)];
        (b[2] - b[0] > 0.0 && b[3] - b[1] > 0.0).then_some(b)
    };
    let media = boxed(b"MediaBox").unwrap_or([0.0, 0.0, 612.0, 792.0]);
    let Some(crop) = boxed(b"CropBox") else { return media };
    let x0 = crop[0].max(media[0]);
    let y0 = crop[1].max(media[1]);
    let x1 = crop[2].min(media[2]);
    let y1 = crop[3].min(media[3]);
    if x1 - x0 <= 0.0 || y1 - y0 <= 0.0 {
        return media;
    }
    [x0, y0, x1, y1]
}

/// How deep `page_strings` follows forms inside forms.
const FORM_DEPTH: usize = 32;

/// The glyph state of a text a form interrupted (`Layout::enter_form`).
struct Saved {
    prev: Option<[f64; 6]>,
    width: f64,
    total: f64,
    height: f64,
    font_size: f64,
    scale: f64,
    last_font_size: f64,
    spaces: [bool; 2],
    next: usize,
    drift: (f64, f64),
}

/// One string `pdf-extract` shows: the horizontal scaling in effect; whether its text matrix was put back to
/// identity since the last one without a line ending (a `BT` or `ET`, or the first string of a content stream); and
/// how many forms were left (`leave`), then entered (`enter`), since the string before it, a form that shows nothing
/// not counted; and whether its stream moved the text matrix since its last string (`moved`).
#[derive(Debug, PartialEq)]
struct Shown {
    scaling: f64,
    fresh: bool,
    leave: u32,
    enter: u32,
    /// Its own content stream set or moved the text matrix (`Tm`, `Td`, `TD`, `T*`) since that stream's last
    /// string: what `end_line` reports, but kept apart from the moves of a form drawn in between.
    moved: bool,
}

/// The forms left and entered since the last string shown, as `Shown` keeps them.
#[derive(Default)]
struct Edges {
    leave: u32,
    enter: u32,
}

/// What a page needs read from its content before it is laid out: its strings (`page_strings`) when it can draw a
/// form (whose own content may set a `Tz`) or its content has the bytes `Tz`; otherwise nothing, and `page_strings`
/// is read later if a mark moves anything (before that, every string's scaling is 100% and the drift is 0, so
/// nothing read late was missed).
fn page_scaling(doc: &Document, page: pdf_extract::ObjectId) -> Option<Vec<Shown>> {
    let content = doc.get_page_content(page).ok()?;
    let resources = inherited_dict(doc, page, b"Resources");
    if !draws_form(doc, resources) && !content.windows(2).any(|w| w == b"Tz") {
        return None;
    }
    let mut out = Vec::new();
    strings_of(doc, &content, resources, 0, &mut out, &mut Edges::default())?;
    Some(out)
}

/// Whether the resources hold a form a page can draw.
fn draws_form(doc: &Document, resources: Option<&pdf_extract::Dictionary>) -> bool {
    let Some(xobjects) = resources
        .and_then(|r| r.get(b"XObject").ok())
        .and_then(|x| deref(doc, x).as_dict().ok())
    else {
        return false;
    };
    xobjects.iter().any(|(_, x)| {
        deref(doc, x)
            .as_stream()
            .is_ok_and(|s| s.dict.get(b"Subtype").and_then(pdf_extract::Object::as_name).ok() == Some(b"Form"))
    })
}

/// Each string `pdf-extract` shows on the page, in the order it shows them, by its rules: every content stream
/// starts at 100% horizontal scaling and the identity text matrix, `q` and `Q` save and restore the scaling, `BT` and
/// `ET` put the text matrix back, a form drawn with `Do` is read in place with a state of its own, and each string of
/// a `Tj` or a `TJ` is one shown. This decodes the page's content a second time.
fn page_strings(doc: &Document, page: pdf_extract::ObjectId) -> Option<Vec<Shown>> {
    let content = doc.get_page_content(page).ok()?;
    let mut out = Vec::new();
    strings_of(
        doc,
        &content,
        inherited_dict(doc, page, b"Resources"),
        0,
        &mut out,
        &mut Edges::default(),
    )?;
    Some(out)
}

/// A page's entry, or its nearest ancestor's in the page tree.
fn inherited<'a>(doc: &'a Document, page: pdf_extract::ObjectId, key: &[u8]) -> Option<&'a pdf_extract::Object> {
    let mut id = page;
    for _ in 0..64 {
        let dict = doc.get_dictionary(id).ok()?;
        if let Ok(value) = dict.get(key) {
            return Some(value);
        }
        id = dict.get(b"Parent").ok()?.as_reference().ok()?;
    }
    None
}

fn inherited_dict<'a>(doc: &'a Document, page: pdf_extract::ObjectId, key: &[u8]) -> Option<&'a pdf_extract::Dictionary> {
    deref(doc, inherited(doc, page, key)?).as_dict().ok()
}

fn deref<'a>(doc: &'a Document, o: &'a pdf_extract::Object) -> &'a pdf_extract::Object {
    match o {
        pdf_extract::Object::Reference(r) => doc.get_object(*r).unwrap_or(o),
        o => o,
    }
}

/// The form named `name` in `resources`' XObjects, with its content as `pdf-extract` reads it.
fn form<'a>(doc: &'a Document, resources: Option<&'a pdf_extract::Dictionary>, name: &[u8]) -> Option<(&'a pdf_extract::Stream, Vec<u8>)> {
    let xobjects = deref(doc, resources?.get(b"XObject").ok()?).as_dict().ok()?;
    let stream = deref(doc, xobjects.get(name).ok()?).as_stream().ok()?;
    let content = if stream.filters().is_ok() {
        stream.decompressed_content().unwrap_or_else(|_| stream.content.clone())
    } else {
        stream.content.clone()
    };
    Some((stream, content))
}

fn form_resources<'a>(
    doc: &'a Document,
    form: &'a pdf_extract::Stream,
    outer: Option<&'a pdf_extract::Dictionary>,
) -> Option<&'a pdf_extract::Dictionary> {
    form.dict
        .get(b"Resources")
        .ok()
        .and_then(|r| deref(doc, r).as_dict().ok())
        .or(outer)
}

fn strings_of(
    doc: &Document,
    content: &[u8],
    resources: Option<&pdf_extract::Dictionary>,
    depth: usize,
    out: &mut Vec<Shown>,
    edges: &mut Edges,
) -> Option<()> {
    use pdf_extract::Object;
    let number = |o: &Object| match o {
        Object::Integer(i) => Some(*i as f64),
        Object::Real(r) => Some(f64::from(*r)),
        _ => None,
    };
    let operations = pdf_extract::content::Content::decode(content).ok()?.operations;
    let mut scaling = 1.0;
    let mut saved = Vec::new();
    let mut fresh = true;
    let mut moved = false;
    let show = |out: &mut Vec<Shown>, edges: &mut Edges, scaling: f64, fresh: &mut bool, moved: &mut bool| {
        let Edges { leave, enter } = std::mem::take(edges);
        out.push(Shown {
            scaling,
            fresh: *fresh,
            leave,
            enter,
            moved: *moved,
        });
        *fresh = false;
        *moved = false;
    };
    for op in operations {
        match op.operator.as_str() {
            "q" => saved.push(scaling),
            "Q" => scaling = saved.pop().unwrap_or(scaling),
            "Tz" => scaling = op.operands.first().and_then(number)? / 100.0,
            "BT" | "ET" => fresh = true,
            "Tm" | "Td" | "TD" | "T*" => moved = true,
            "Tj" => show(out, edges, scaling, &mut fresh, &mut moved),
            "TJ" => {
                if let Some(Object::Array(items)) = op.operands.first() {
                    for _ in items.iter().filter(|o| matches!(o, Object::String(..))) {
                        show(out, edges, scaling, &mut fresh, &mut moved);
                    }
                }
            }
            "Do" if depth < FORM_DEPTH => {
                let name = op.operands.first()?.as_name().ok()?;
                let (stream, inner) = form(doc, resources, name)?;
                // PDF.js reads a form's text with a state of its own and the outer one's back after it; `pdf-extract`
                // leaves the outer text matrix where the form found it.
                edges.enter += 1;
                strings_of(doc, &inner, form_resources(doc, stream, resources), depth + 1, out, edges)?;
                if edges.enter > 0 {
                    edges.enter -= 1;
                } else {
                    edges.leave += 1;
                }
            }
            _ => {}
        }
    }
    Some(())
}

/// The document, opened as PDF.js opens one: an empty user password is tried; another one is refused. Then two
/// things `pdf-extract` reads differently from PDF.js are put in the form it reads as PDF.js does (`repair`).
fn open(bytes: &[u8]) -> Result<Document, &'static str> {
    let mut doc = Document::load_mem(bytes).map_err(|_| "invalid_pdf")?;
    if doc.is_encrypted() && doc.decrypt("").is_err() {
        return Err("password");
    }
    repair(&mut doc);
    Ok(doc)
}

/// The highest CID a font's widths may name (PDF.js refuses a CID past it in a CMap).
const MAX_CID: usize = 0xffff;
/// What the `/W` rewrite may do in all, across every font of the file: CID slots set while reading the arrays
/// (a hostile file can repeat a range of 65,536 CIDs in a few bytes), and widths written back (each a
/// `lopdf::Object`, 120 bytes: 262,144 is about 31 MB). Past either, the remaining fonts keep their `/W` as it
/// is: their text still reads, with `pdf-extract`'s widths.
const WIDTH_SLOT_BUDGET: usize = 1 << 24;
const WIDTH_OBJECT_BUDGET: usize = 1 << 18;

/// Rewrites, in the loaded document only, the two forms `pdf-extract` misreads:
///
/// - a CID font's `/W` range, `first last width`: `pdf-extract` reads `first` for all three, so every glyph in the
///   range takes the default width (often 0) and PDF.js's gap rule sees a space after each. The array is read as
///   PDF.js reads it, into one width per CID from 0 to 65535 (a later entry overriding an earlier one), and written
///   back as lists of consecutive CIDs, within the budgets above.
/// - a ToUnicode CMap's hexadecimal string with an odd number of digits (`<1f4c4>` for U+1F4C4): its parser
///   loses its place and panics past the end. PDF.js pads the last digit with a 0 and, for a destination of an odd
///   number of bytes, puts a 0 byte in front (`<001f4c40>`); the string is rewritten so.
fn repair(doc: &mut Document) {
    use pdf_extract::Object;
    let mut widths = Vec::new();
    let mut cmaps = Vec::new();
    for (id, object) in &doc.objects {
        let dict = match object {
            Object::Dictionary(d) => d,
            Object::Stream(s) => &s.dict,
            _ => continue,
        };
        if let Ok(Object::Reference(r)) = dict.get(b"ToUnicode") {
            cmaps.push(*r);
        }
        let cid = matches!(
            dict.get(b"Subtype").and_then(Object::as_name),
            Ok(b"CIDFontType0" | b"CIDFontType2")
        );
        match dict.get(b"W") {
            Ok(Object::Array(_)) if cid => widths.push((*id, true)),
            Ok(Object::Reference(r)) if cid => widths.push((*r, false)),
            _ => {}
        }
    }
    let mut budget = WidthBudget {
        slots: WIDTH_SLOT_BUDGET,
        objects: WIDTH_OBJECT_BUDGET,
        table: Vec::new(),
    };
    for (id, in_font) in widths {
        let array = match doc.get_object(id) {
            Ok(Object::Dictionary(d)) if in_font => d.get(b"W").ok().and_then(|w| w.as_array().ok()),
            Ok(Object::Array(a)) if !in_font => Some(a),
            _ => None,
        };
        let Some(rewritten) = array.and_then(|w| expanded_widths(doc, w, &mut budget)) else {
            continue;
        };
        match doc.get_object_mut(id) {
            Ok(Object::Dictionary(d)) => d.set("W", Object::Array(rewritten)),
            Ok(other) => *other = Object::Array(rewritten),
            Err(_) => {}
        }
    }
    cmaps.sort();
    cmaps.dedup();
    for id in cmaps {
        let Ok(Object::Stream(stream)) = doc.get_object_mut(id) else {
            continue;
        };
        let content = stream.decompressed_content().unwrap_or_else(|_| stream.content.clone());
        if let Some(even) = even_hex_strings(&content) {
            stream.set_plain_content(even);
        }
    }
}

/// What is left of the `/W` rewrite's budgets, and the one table of widths by CID it reuses font after font.
struct WidthBudget {
    slots: usize,
    objects: usize,
    table: Vec<f32>,
}

/// A `/W` array read as PDF.js reads it (`extractWidths`) and written back as lists of consecutive CIDs, or None
/// when it has no range, or when reading or writing it would pass what is left of the budget.
fn expanded_widths(doc: &Document, w: &[pdf_extract::Object], budget: &mut WidthBudget) -> Option<Vec<pdf_extract::Object>> {
    use pdf_extract::Object;
    let resolve = |o: &Object| -> Option<Object> {
        match o {
            Object::Reference(r) => doc.get_object(*r).ok().cloned(),
            o => Some(o.clone()),
        }
    };
    let number = |o: &Object| match o {
        Object::Integer(i) => Some(*i as f32),
        Object::Real(r) => Some(*r),
        _ => None,
    };
    let table = &mut budget.table;
    table.clear();
    table.resize(MAX_CID + 1, f32::NAN);
    // The CIDs `first..=last` that have a slot, or None for a range wholly outside 0..=65535.
    let slots = |first: i64, last: i64| -> Option<std::ops::RangeInclusive<usize>> {
        let lo = usize::try_from(first.max(0)).ok()?;
        let hi = usize::try_from(last.min(MAX_CID as i64)).ok()?;
        (lo <= hi).then_some(lo..=hi)
    };
    let mut ranged = false;
    let mut i = 0;
    while i + 1 < w.len() {
        let Some(Object::Integer(first)) = resolve(&w[i]) else { break };
        match resolve(&w[i + 1]) {
            Some(Object::Array(list)) => {
                let last = first.saturating_add(list.len() as i64 - 1);
                if let Some(range) = slots(first, last) {
                    budget.slots = budget.slots.checked_sub(range.end() - range.start() + 1)?;
                    for (cid, o) in (first..).zip(&list) {
                        let (Ok(cid), Some(width)) = (usize::try_from(cid), resolve(o).as_ref().and_then(number)) else {
                            continue;
                        };
                        if let Some(slot) = table.get_mut(cid) {
                            *slot = width;
                        }
                    }
                }
                i += 2;
            }
            Some(Object::Integer(last)) => {
                ranged = true;
                let width = w.get(i + 2).and_then(resolve).as_ref().and_then(number);
                if let (Some(width), Some(range)) = (width, slots(first, last)) {
                    budget.slots = budget.slots.checked_sub(range.end() - range.start() + 1)?;
                    table[range].fill(width);
                }
                i += 3;
            }
            _ => break,
        }
    }
    if !ranged {
        return None;
    }
    let mut out = Vec::new();
    let mut cid = 0;
    while cid <= MAX_CID {
        if table[cid].is_nan() {
            cid += 1;
            continue;
        }
        let start = cid;
        while cid <= MAX_CID && !table[cid].is_nan() {
            cid += 1;
        }
        budget.objects = budget.objects.checked_sub(cid - start + 2)?;
        out.push(Object::Integer(start as i64));
        out.push(Object::Array(table[start..cid].iter().map(|&w| Object::Real(w)).collect()));
    }
    Some(out)
}

/// The CMap with each odd-length hexadecimal string made even as PDF.js reads it, or None when it has none.
fn even_hex_strings(cmap: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(cmap.len() + 16);
    let mut changed = false;
    let mut i = 0;
    while i < cmap.len() {
        if cmap[i] != b'<' || cmap.get(i + 1) == Some(&b'<') {
            let step = if cmap[i] == b'<' { 2 } else { 1 };
            out.extend_from_slice(&cmap[i..(i + step).min(cmap.len())]);
            i += step;
            continue;
        }
        let Some(end) = cmap[i..].iter().position(|&b| b == b'>').map(|p| i + p) else {
            out.extend_from_slice(&cmap[i..]);
            break;
        };
        let inner = &cmap[i + 1..end];
        let digits: Vec<u8> = inner.iter().copied().filter(|b| !b.is_ascii_whitespace()).collect();
        if digits.len() % 2 == 1 && digits.iter().all(u8::is_ascii_hexdigit) {
            changed = true;
            out.push(b'<');
            if digits.len().div_ceil(2) % 2 == 1 {
                out.extend_from_slice(b"00");
            }
            out.extend_from_slice(&digits);
            out.extend_from_slice(b"0>");
        } else {
            out.extend_from_slice(&cmap[i..=end]);
        }
        i = end + 1;
    }
    changed.then_some(out)
}

/// The whole text, pages joined and normalised, cut at `cap` UTF-16 units.
pub fn text(bytes: &[u8], cap: usize) -> Result<String, String> {
    let doc = open(bytes).map_err(|e| e.to_string())?;
    let mut out = layout(Into::Normalized(Normalized {
        out: String::new(),
        units: 0,
        cap,
        spaces: false,
        breaks: 0,
    }));
    let pages = doc.get_pages();
    for (i, (number, id)) in pages.iter().enumerate() {
        if i > 0 && out.put("\n").is_err() {
            break;
        }
        out.view = view(&doc, *id);
        out.strings = page_scaling(&doc, *id);
        out.read = out.strings.is_some();
        out.source = Some((&doc, *id));
        match pdf_extract::output_doc_page(&doc, &mut out, *number) {
            Ok(()) => {}
            Err(_) if out.full => break,
            Err(e) => return Err(format!("page {number}: {e}")),
        }
    }
    let Into::Normalized(mut n) = out.into else { unreachable!() };
    if !out.full {
        n.flush();
    }
    Ok(utf16::prefix(&n.out, cap).to_string())
}

/// Each page's text (trimmed), for `pdfPages`; refusals are `extractPdfPages`'s codes.
pub fn pages(bytes: &[u8], max_pages: usize, max_chars: usize) -> Result<Vec<String>, &'static str> {
    let doc = open(bytes)?;
    let numbers = doc.get_pages();
    if numbers.len() > max_pages {
        return Err("page_limit");
    }
    let mut length = 0;
    let mut out = Vec::with_capacity(numbers.len());
    for (number, id) in numbers {
        let mut page = layout(Into::Items(Joined {
            text: String::new(),
            units: 0,
            separator: ' ',
            item: String::new(),
        }));
        page.view = view(&doc, id);
        page.strings = page_scaling(&doc, id);
        page.read = page.strings.is_some();
        page.source = Some((&doc, id));
        pdf_extract::output_doc_page(&doc, &mut page, number).map_err(|_| "invalid_pdf")?;
        let Into::Items(Joined { text, units, .. }) = page.into else {
            unreachable!()
        };
        length += units;
        if length > max_chars {
            return Err("text_limit");
        }
        out.push(utf16::trim(&text).to_string());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pdf_extract::Object;

    #[test]
    fn odd_hex_strings_are_read_as_pdfjs_reads_them() {
        let cmap = b"1 beginbfchar\n<01ea> <1f4c4>\nendbfchar /CIDSystemInfo <</Registry(Adobe)>> <abc>";
        let even = even_hex_strings(cmap).unwrap();
        assert_eq!(
            String::from_utf8(even).unwrap(),
            "1 beginbfchar\n<01ea> <001f4c40>\nendbfchar /CIDSystemInfo <</Registry(Adobe)>> <abc0>"
        );
        assert_eq!(even_hex_strings(b"<0001> <0041>"), None);
    }

    fn budget() -> WidthBudget {
        WidthBudget {
            slots: WIDTH_SLOT_BUDGET,
            objects: WIDTH_OBJECT_BUDGET,
            table: Vec::new(),
        }
    }

    #[test]
    fn width_ranges_are_written_out() {
        let doc = Document::with_version("1.4");
        let w = vec![
            Object::Integer(1),
            Object::Integer(3),
            Object::Integer(600),
            Object::Integer(5),
            Object::Array(vec![Object::Real(250.5)]),
            Object::Integer(9),
            Object::Integer(8),
            Object::Integer(100),
            // A later entry overrides an earlier one, as in PDF.js.
            Object::Integer(2),
            Object::Array(vec![Object::Integer(700)]),
        ];
        let out = expanded_widths(&doc, &w, &mut budget()).unwrap();
        assert_eq!(
            out,
            vec![
                Object::Integer(1),
                Object::Array(vec![Object::Real(600.0), Object::Real(700.0), Object::Real(600.0)]),
                Object::Integer(5),
                Object::Array(vec![Object::Real(250.5)]),
            ]
        );
        // No range: nothing to rewrite.
        assert_eq!(expanded_widths(&doc, &w[3..5], &mut budget()), None);
    }

    #[test]
    fn width_ranges_stay_inside_the_cids_and_the_budget() {
        let doc = Document::with_version("1.4");
        let range = |first: i64, last: i64| [Object::Integer(first), Object::Integer(last), Object::Integer(1)];
        // Ranges reaching past either end of the CIDs are cut to them.
        let w: Vec<Object> = [range(-1_000_000_000_000, 0), range(65_000, i64::MAX)].concat();
        let out = expanded_widths(&doc, &w, &mut budget()).unwrap();
        assert_eq!(out[1].as_array().unwrap().len(), 1);
        assert_eq!(out[3].as_array().unwrap().len(), 536);
        // The same full range many times over: one width per CID, however often it is repeated...
        let w: Vec<Object> = std::iter::repeat_n(range(0, 65_535), 65).flatten().collect();
        let mut b = budget();
        let out = expanded_widths(&doc, &w, &mut b).unwrap();
        assert_eq!(out[1].as_array().unwrap().len(), 65_536);
        assert_eq!(b.objects, WIDTH_OBJECT_BUDGET - 65_538);
        // ...and past the budgets, the font is left as it is.
        let w: Vec<Object> = std::iter::repeat_n(range(0, 65_535), 257).flatten().collect();
        assert_eq!(expanded_widths(&doc, &w, &mut budget()), None);
        let mut b = budget();
        b.objects = 1_000;
        assert_eq!(expanded_widths(&doc, &range(0, 65_535), &mut b), None);
    }

    /// A PDF of these objects, numbered from 1 (object 1 the catalog).
    fn pdf(objects: &[String]) -> Vec<u8> {
        let mut out = b"%PDF-1.4\n".to_vec();
        let mut offsets = Vec::new();
        for (i, o) in objects.iter().enumerate() {
            offsets.push(out.len());
            out.extend_from_slice(format!("{} 0 obj\n{o}\nendobj\n", i + 1).as_bytes());
        }
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes());
        for o in offsets {
            out.extend_from_slice(format!("{o:010} 00000 n \n").as_bytes());
        }
        out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", objects.len() + 1).as_bytes());
        out
    }

    fn stream(dict: &str, content: &str) -> String {
        format!("<< {dict} /Length {} >>\nstream\n{content}\nendstream", content.len())
    }

    #[test]
    fn strings_record_text_objects_and_forms() {
        let page_of = |form: &str| {
            pdf(&[
                "<< /Type /Catalog /Pages 2 0 R >>".into(),
                "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 4 0 R >> /XObject << /Fm 6 0 R /Empty 7 0 R >> >> /Contents 5 0 R >>".into(),
                "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
                stream("", "BT /F 12 Tf 50 Tz (a) Tj /Fm Do 0 -20 Td (b) Tj /Empty Do [(c) 10 (d)] TJ ET BT (e) Tj ET"),
                stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9]", form),
                stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9]", "q Q"),
            ])
        };
        let shown = |scaling, fresh, leave, enter, moved| Shown {
            scaling,
            fresh,
            leave,
            enter,
            moved,
        };
        // A form starts at 100% and fresh, and the string after it goes back to the text it interrupted; a form that
        // shows nothing counts for nothing. A move counts for the string after it in its own stream only: the form's
        // last `Td` is not the outer "b"'s, the outer `Td` after the form is.
        let doc = open(&page_of("BT /F 12 Tf 9 9 Td (f) Tj 0 -9 Td ET")).unwrap();
        assert_eq!(
            page_strings(&doc, doc.get_pages()[&1]).unwrap(),
            vec![
                shown(0.5, true, 0, 0, false),
                shown(1.0, true, 0, 1, true),
                shown(0.5, false, 1, 0, true),
                shown(0.5, false, 0, 0, false),
                shown(0.5, false, 0, 0, false),
                shown(0.5, true, 0, 0, false),
            ]
        );
        // A form drawing one its resources do not hold: the page's strings cannot be read.
        let doc = open(&page_of("BT /F 12 Tf (f) Tj /Missing Do ET")).unwrap();
        assert!(page_strings(&doc, doc.get_pages()[&1]).is_none());
    }

    #[test]
    fn a_string_past_what_was_read_is_at_full_scaling() {
        let mut page = layout(Into::Items(Joined {
            text: String::new(),
            units: 0,
            separator: ' ',
            item: String::new(),
        }));
        page.strings = Some(vec![Shown {
            scaling: 0.5,
            fresh: false,
            leave: 0,
            enter: 0,
            moved: false,
        }]);
        page.begin_word().unwrap();
        assert_eq!(page.horizontal, 0.5);
        page.begin_word().unwrap();
        assert_eq!(page.horizontal, 1.0);
    }

    #[test]
    fn categories_follow_pdfjs() {
        assert!(category(" ") == Category::Whitespace);
        assert!(category("\u{a0}") == Category::Whitespace);
        assert!(category("\u{301}") == Category::ZeroWidthDiacritic);
        assert!(category("\u{93e}") == Category::Other);
        assert!(category("\u{bbe}") == Category::Other);
        assert!(category("\u{20dd}") == Category::Other);
        assert!(category("a\u{301}") == Category::ZeroWidthDiacritic);
        assert!(category("\u{ad}") == Category::InvisibleFormatMark);
        assert!(category("fi") == Category::Other);
    }
}
