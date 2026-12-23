//! A DOCX's text as Mammoth's `extractRawText` gives it (the Node reader's DOCX path), without Mammoth's memory:
//! the body is read one top-level element at a time and dropped once its text is written, and reading stops
//! once the text passes the cap. What Mammoth does that this follows (`mammoth/lib/docx/body-reader.js`,
//! `raw-text.js`): a paragraph's text and then a blank line; a tab is a tab; a line or page break, a picture, a
//! note or comment reference and a checkbox are nothing; deleted runs, deleted rows and field instructions are
//! left out; a deleted paragraph's content joins the next paragraph; a VML picture's text box comes after the
//! paragraph that holds it; a DrawingML text box is read only through its `mc:Fallback`; a table cell merged into
//! the one above it is dropped with its text; an element Mammoth does not know is skipped whole.
//!
//! Where Mammoth would throw, or where this is not sure to answer as it would (a `w:sym`, an entity it does
//! not know, a `w:t` split by a comment), this returns an error, and the Node side reads the file the old way.
//! Unlike Mammoth it does not read the styles, numbering, notes or comments parts, which never reach the raw
//! text, so a document whose only damage is in one of those parts is read here and refused by Mammoth.

use std::collections::HashSet;
use std::mem::take;

use quick_xml::events::Event;
use quick_xml::name::ResolveResult;
use quick_xml::NsReader;

use crate::office::OFFICE_XML_BUDGET;
use crate::utf16;
use crate::zip::{Zip, ZipError};

pub type Bail = String;

#[derive(Clone)]
enum N {
    El(El),
    Text(String),
}

#[derive(Clone)]
struct El {
    name: String,
    attrs: Vec<(String, String)>,
    children: Vec<N>,
}

impl El {
    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
    fn first(&self, name: &str) -> Option<&El> {
        self.children.iter().find_map(|c| match c {
            N::El(e) if e.name == name => Some(e),
            _ => None,
        })
    }
    /// Mammoth's `text()`: no children is "", one text child is its value, anything else throws.
    fn text(&self) -> Result<&str, Bail> {
        match self.children.as_slice() {
            [] => Ok(""),
            [N::Text(t)] => Ok(t),
            _ => Err(format!("{}: text split by other nodes", self.name)),
        }
    }
}

const NAMESPACES: &[(&str, &str)] = &[
    ("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "w"),
    ("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "r"),
    ("http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing", "wp"),
    ("http://schemas.openxmlformats.org/drawingml/2006/main", "a"),
    ("http://schemas.openxmlformats.org/drawingml/2006/picture", "pic"),
    ("http://purl.oclc.org/ooxml/wordprocessingml/main", "w"),
    ("http://purl.oclc.org/ooxml/officeDocument/relationships", "r"),
    ("http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing", "wp"),
    ("http://purl.oclc.org/ooxml/drawingml/main", "a"),
    ("http://purl.oclc.org/ooxml/drawingml/picture", "pic"),
    ("http://schemas.openxmlformats.org/package/2006/content-types", "content-types"),
    ("http://schemas.openxmlformats.org/package/2006/relationships", "relationships"),
    ("http://schemas.openxmlformats.org/markup-compatibility/2006", "mc"),
    ("urn:schemas-microsoft-com:vml", "v"),
    ("urn:schemas-microsoft-com:office:word", "office-word"),
    ("http://schemas.microsoft.com/office/word/2010/wordml", "wordml"),
];

/// A name as Mammoth's XML reader gives it: a known namespace's prefix, `{uri}` for another, bare for none.
fn mapped(ns: ResolveResult, local: &str) -> Result<String, Bail> {
    match ns {
        ResolveResult::Unbound => Ok(local.to_string()),
        ResolveResult::Bound(uri) => {
            let uri: &str = uri.as_ref();
            Ok(match NAMESPACES.iter().find(|(u, _)| *u == uri) {
                Some((_, p)) => format!("{p}:{local}"),
                None => format!("{{{uri}}}{local}"),
            })
        }
        ResolveResult::Unknown(p) => Err(format!("undeclared prefix {p}")),
    }
}

/// xmldom's line endings (`normalizeLineEndings`), applied to the whole input before it is parsed.
fn normalize_line_endings(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' => {
                if matches!(chars.peek(), Some('\n') | Some('\u{85}')) {
                    chars.next();
                }
                out.push('\n');
            }
            '\u{85}' | '\u{2028}' => out.push('\n'),
            c => out.push(c),
        }
    }
    out
}

struct Parser<'a> {
    reader: NsReader<&'a [u8]>,
}

enum Step {
    Open(El),
    Leaf(El),
    Close,
    Text(String),
    /// A comment, CDATA section or processing instruction: nothing Mammoth keeps, but it ends a text node.
    Break,
    End,
}

fn reference(name: &str) -> Result<String, Bail> {
    Ok(match name {
        "amp" => "&".into(),
        "lt" => "<".into(),
        "gt" => ">".into(),
        "quot" => "\"".into(),
        "apos" => "'".into(),
        s => {
            let code = if let Some(h) = s.strip_prefix("#x") {
                u32::from_str_radix(h, 16).ok()
            } else if let Some(d) = s.strip_prefix('#') {
                d.parse().ok()
            } else {
                None
            };
            code.and_then(char::from_u32).ok_or_else(|| format!("entity &{s};"))?.to_string()
        }
    })
}

impl<'a> Parser<'a> {
    fn new(xml: &'a str) -> Parser<'a> {
        let mut reader = NsReader::from_reader(xml.as_bytes());
        reader.config_mut().trim_text(false);
        Parser { reader }
    }

    fn element(&self, e: &quick_xml::events::BytesStart) -> Result<El, Bail> {
        let (ns, local) = self.reader.resolver().resolve_element(e.name());
        let name = mapped(ns, local.as_ref())?;
        let mut attrs = Vec::new();
        for a in e.attributes() {
            let a = a.map_err(|err| err.to_string())?;
            let (ns, local) = self.reader.resolver().resolve_attribute(a.key);
            let value = a
                .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                .map_err(|err| err.to_string())?
                .into_owned();
            attrs.push((mapped(ns, local.as_ref())?, value));
        }
        Ok(El {
            name,
            attrs,
            children: Vec::new(),
        })
    }

    fn step(&mut self) -> Result<Step, Bail> {
        let (_, event) = self.reader.read_resolved_event().map_err(|e| e.to_string())?;
        Ok(match event {
            Event::Start(e) => Step::Open(self.element(&e)?),
            Event::Empty(e) => Step::Leaf(self.element(&e)?),
            Event::End(_) => Step::Close,
            Event::Text(t) => Step::Text(t.into_inner().into_owned()),
            Event::GeneralRef(r) => Step::Text(reference(r.as_ref())?),
            Event::CData(_) | Event::Comment(_) | Event::PI(_) => Step::Break,
            Event::Decl(_) | Event::DocType(_) => Step::Break,
            Event::Eof => Step::End,
        })
    }

    /// The rest of an element opened by `open`, children and all.
    fn subtree(&mut self, open: El) -> Result<El, Bail> {
        let mut stack = vec![open];
        let mut text: Option<String> = None;
        loop {
            let step = self.step()?;
            if !matches!(step, Step::Text(_)) {
                if let Some(t) = text.take() {
                    stack.last_mut().expect("open element").children.push(N::Text(t));
                }
            }
            match step {
                Step::Open(e) => stack.push(e),
                Step::Leaf(e) => stack.last_mut().expect("open element").children.push(N::El(e)),
                Step::Close => {
                    let done = stack.pop().expect("open element");
                    match stack.last_mut() {
                        Some(parent) => parent.children.push(N::El(done)),
                        None => return Ok(done),
                    }
                }
                Step::Text(t) => text.get_or_insert_with(String::new).push_str(&t),
                Step::Break => {}
                Step::End => return Err("unexpected end of the XML".into()),
            }
        }
    }

    /// Skip to the end of an element already opened.
    fn skip(&mut self) -> Result<(), Bail> {
        let mut depth = 1;
        while depth > 0 {
            match self.step()? {
                Step::Open(_) => depth += 1,
                Step::Close => depth -= 1,
                Step::End => return Err("unexpected end of the XML".into()),
                _ => {}
            }
        }
        Ok(())
    }

    /// The document's root element, its children not yet read; `None` for a root that is empty.
    fn root(&mut self) -> Result<Option<El>, Bail> {
        loop {
            match self.step()? {
                Step::Open(e) => return Ok(Some(e)),
                Step::Leaf(_) => return Ok(None),
                Step::End => return Err("no root element".into()),
                _ => {}
            }
        }
    }
}

/// The text of a mammoth document element.
#[derive(Debug)]
enum D {
    Text(String),
    Tab,
    Para(Vec<D>),
    Group(Vec<D>),
    Row(Vec<D>),
    Cell {
        children: Vec<D>,
        span: f64,
        vmerge: Option<bool>,
    },
    /// Something with no text: a break, a picture, a checkbox, a note, comment or bookmark mark.
    Leaf,
}

/// A read element: what it is, and what it carries out to the paragraph around it (a VML picture's text box).
#[derive(Default)]
struct R {
    value: Vec<D>,
    extra: Vec<D>,
}

impl R {
    fn of(d: D) -> R {
        R {
            value: vec![d],
            extra: Vec::new(),
        }
    }
}

const IGNORED_CHILDREN: &[&str] = &[
    "w:customXml",
    "w:ins",
    "w:moveFromRangeEnd",
    "w:moveFromRangeStart",
    "w:moveTo",
    "w:moveToRangeEnd",
    "w:moveToRangeStart",
    "w:object",
    "w:smartTag",
    "w:drawing",
    "v:roundrect",
    "v:shape",
    "v:textbox",
    "w:txbxContent",
    "v:group",
    "v:rect",
];

/// `parseInt(s, 10)`.
fn parse_int(s: &str) -> f64 {
    let s = utf16::trim_start(s);
    let (sign, digits) = match s.as_bytes().first() {
        Some(b'-') => (-1.0, &s[1..]),
        Some(b'+') => (1.0, &s[1..]),
        _ => (1.0, s),
    };
    let end = digits.bytes().position(|b| !b.is_ascii_digit()).unwrap_or(digits.len());
    if end == 0 {
        return f64::NAN;
    }
    sign * digits[..end].parse::<f64>().unwrap_or(f64::NAN)
}

fn number_key(n: f64) -> String {
    if n.is_nan() {
        "NaN".into()
    } else if n == 0.0 {
        "0".into()
    } else {
        format!("{n}")
    }
}

#[derive(Default)]
struct Body {
    /// A deleted paragraph's content, waiting for the next paragraph.
    deleted: Vec<N>,
}

impl Body {
    fn all<'n>(&mut self, nodes: impl IntoIterator<Item = &'n N>) -> Result<R, Bail> {
        let mut out = R::default();
        for n in nodes {
            if let N::El(e) = n {
                let r = self.read(e)?;
                out.value.extend(r.value);
                out.extra.extend(r.extra);
            }
        }
        Ok(out)
    }

    fn read(&mut self, e: &El) -> Result<R, Bail> {
        Ok(match e.name.as_str() {
            "w:p" => {
                let deleted = e
                    .first("w:pPr")
                    .and_then(|p| p.first("w:rPr"))
                    .and_then(|r| r.first("w:del"))
                    .is_some();
                if deleted {
                    self.deleted.extend(e.children.iter().cloned());
                    return Ok(R::default());
                }
                let before = take(&mut self.deleted);
                let r = self.all(before.iter().chain(e.children.iter()))?;
                let mut value = vec![D::Para(r.value)];
                value.extend(r.extra);
                R { value, extra: Vec::new() }
            }
            "w:r" => {
                let r = self.all(&e.children)?;
                R {
                    value: vec![D::Group(r.value)],
                    extra: r.extra,
                }
            }
            "w:t" => R::of(D::Text(e.text()?.to_string())),
            "w:tab" => R::of(D::Tab),
            "w:noBreakHyphen" => R::of(D::Text("\u{2011}".into())),
            "w:softHyphen" => R::of(D::Text("\u{ad}".into())),
            "w:sym" => return Err("w:sym".into()),
            "w:instrText" => {
                e.text()?;
                R::default()
            }
            "w:fldChar" => R::default(),
            "w:hyperlink" => {
                let r = self.all(&e.children)?;
                if e.attr("r:id").is_some() || e.attr("w:anchor").is_some() {
                    R {
                        value: vec![D::Group(r.value)],
                        extra: r.extra,
                    }
                } else {
                    r
                }
            }
            "w:tbl" => {
                let r = self.all(&e.children)?;
                R {
                    value: vec![D::Group(row_spans(r.value))],
                    extra: r.extra,
                }
            }
            "w:tr" => {
                if e.first("w:trPr").and_then(|p| p.first("w:del")).is_some() {
                    return Ok(R::default());
                }
                let r = self.all(&e.children)?;
                R {
                    value: vec![D::Row(r.value)],
                    extra: r.extra,
                }
            }
            "w:tc" => {
                let r = self.all(&e.children)?;
                let props = e.first("w:tcPr");
                let span = match props.and_then(|p| p.first("w:gridSpan")).and_then(|g| g.attr("w:val")) {
                    Some(v) if !v.is_empty() => parse_int(v),
                    _ => 1.0,
                };
                let vmerge = props
                    .and_then(|p| p.first("w:vMerge"))
                    .map(|v| matches!(v.attr("w:val"), None | Some("") | Some("continue")));
                R {
                    value: vec![D::Cell {
                        children: r.value,
                        span,
                        vmerge,
                    }],
                    extra: r.extra,
                }
            }
            "w:footnoteReference" | "w:endnoteReference" | "w:commentReference" => R::of(D::Leaf),
            "w:br" => match e.attr("w:type") {
                None | Some("textWrapping") | Some("page") | Some("column") => R::of(D::Leaf),
                Some(_) => R::default(),
            },
            "w:bookmarkStart" => {
                if e.attr("w:name") == Some("_GoBack") {
                    R::default()
                } else {
                    R::of(D::Leaf)
                }
            }
            "mc:AlternateContent" => match e.first("mc:Fallback") {
                Some(f) => self.all(&f.children)?,
                None => R::default(),
            },
            "w:sdt" => {
                let content = match e.first("w:sdtContent") {
                    Some(c) => self.all(&c.children)?,
                    None => R::default(),
                };
                if e.first("w:sdtPr").and_then(|p| p.first("wordml:checkbox")).is_some() {
                    let mut value = content.value;
                    if replace_first_text(&mut value) {
                        R {
                            value,
                            extra: content.extra,
                        }
                    } else {
                        R {
                            value: vec![D::Leaf],
                            extra: content.extra,
                        }
                    }
                } else {
                    content
                }
            }
            "w:pict" => {
                let r = self.all(&e.children)?;
                let mut extra = r.extra;
                extra.extend(r.value);
                R { value: Vec::new(), extra }
            }
            "wp:inline" | "wp:anchor" => {
                let mut blips = 0;
                for g in children_named(e, "a:graphic") {
                    for d in children_named(g, "a:graphicData") {
                        for p in children_named(d, "pic:pic") {
                            for f in children_named(p, "pic:blipFill") {
                                blips += children_named(f, "a:blip")
                                    .filter(|b| b.attr("r:embed").is_some() || b.attr("r:link").is_some())
                                    .count();
                            }
                        }
                    }
                }
                R {
                    value: (0..blips).map(|_| D::Leaf).collect(),
                    extra: Vec::new(),
                }
            }
            "v:imagedata" => {
                if e.attr("r:id").is_some() {
                    R::of(D::Leaf)
                } else {
                    R::default()
                }
            }
            name if IGNORED_CHILDREN.contains(&name) => self.all(&e.children)?,
            _ => R::default(),
        })
    }
}

fn children_named<'e>(e: &'e El, name: &'e str) -> impl Iterator<Item = &'e El> + 'e {
    e.children.iter().filter_map(move |c| match c {
        N::El(c) if c.name == name => Some(c),
        _ => None,
    })
}

/// A checkbox content control: its first non-empty text becomes the checkbox (which has no text).
fn replace_first_text(value: &mut [D]) -> bool {
    for d in value.iter_mut() {
        match d {
            D::Text(t) if !t.is_empty() => {
                *d = D::Leaf;
                return true;
            }
            D::Para(c) | D::Group(c) | D::Row(c) | D::Cell { children: c, .. } => {
                if replace_first_text(c) {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
}

/// Mammoth's `calculateRowSpans`: a cell merged into the one above it is dropped, its text with it, when the
/// table is only rows of cells.
fn row_spans(mut rows: Vec<D>) -> Vec<D> {
    let only_cells = rows.iter().all(|r| match r {
        D::Row(cells) => cells.iter().all(|c| matches!(c, D::Cell { .. })),
        _ => false,
    });
    if !only_cells {
        return rows;
    }
    let mut columns: HashSet<String> = HashSet::new();
    for row in rows.iter_mut() {
        let D::Row(cells) = row else { continue };
        let mut index = 0.0f64;
        let mut kept = Vec::with_capacity(cells.len());
        for cell in take(cells) {
            let D::Cell { span, vmerge, .. } = &cell else { continue };
            let key = number_key(index);
            index += *span;
            if *vmerge == Some(true) && columns.contains(&key) {
                continue;
            }
            columns.insert(key);
            kept.push(cell);
        }
        *cells = kept;
    }
    rows
}

struct Out {
    text: String,
    units: usize,
    cap: usize,
}

impl Out {
    fn full(&self) -> bool {
        self.units > self.cap
    }
    fn push(&mut self, s: &str) {
        self.text.push_str(s);
        self.units += utf16::len(s);
    }
    fn write(&mut self, d: &D) {
        if self.full() {
            return;
        }
        match d {
            D::Text(t) => self.push(t),
            D::Tab => self.push("\t"),
            D::Para(c) => {
                c.iter().for_each(|d| self.write(d));
                self.push("\n\n");
            }
            D::Group(c) | D::Row(c) | D::Cell { children: c, .. } => c.iter().for_each(|d| self.write(d)),
            D::Leaf => {}
        }
    }
}

fn xml_of(zip: &mut Zip, name: &str) -> Result<Option<String>, Bail> {
    let text = zip.text(name).map_err(|e| match e {
        ZipError::TooLarge => "too large".to_string(),
        ZipError::Unreadable(s) => s,
    })?;
    Ok(text.map(|mut t| {
        if t.starts_with('\u{feff}') {
            t.drain(..'\u{feff}'.len_utf8());
        }
        // A copy only when there is a line ending to change: the part can be the whole 32 MB budget.
        if t.contains(['\r', '\u{85}', '\u{2028}']) {
            normalize_line_endings(&t)
        } else {
            t
        }
    }))
}

/// The main document's part name, as Mammoth finds it from `_rels/.rels`.
fn main_document(zip: &mut Zip) -> Result<String, Bail> {
    const TYPE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
    let mut targets = Vec::new();
    if let Some(xml) = xml_of(zip, "_rels/.rels")? {
        let mut p = Parser::new(&xml);
        if let Some(open) = p.root()? {
            let root = p.subtree(open)?;
            for rel in children_named(&root, "relationships:Relationship") {
                if rel.attr("Type") == Some(TYPE) {
                    if let Some(t) = rel.attr("Target") {
                        targets.push(t.strip_prefix('/').unwrap_or(t).to_string());
                    }
                }
            }
        }
    }
    let found = targets
        .into_iter()
        .find(|t| zip.has(t))
        .unwrap_or_else(|| "word/document.xml".into());
    if !zip.has(&found) {
        return Err("no main document part".into());
    }
    Ok(found)
}

/// The text of a DOCX already measured by `docx_inflation`, cut at `cap` UTF-16 units; `(text, truncated)`.
pub fn docx_text(bytes: &[u8], cap: usize) -> Result<(String, bool), Bail> {
    let mut zip = Zip::open(bytes, OFFICE_XML_BUDGET).ok_or("not a zip this reads")?;
    let part = main_document(&mut zip)?;
    let xml = xml_of(&mut zip, &part)?.unwrap_or_default();
    drop(zip);
    let mut p = Parser::new(&xml);
    let mut out = Out {
        text: String::new(),
        units: 0,
        cap,
    };
    let Some(_root) = p.root()? else { return Err("no body".into()) };
    let mut body = Body::default();
    loop {
        match p.step()? {
            Step::Open(e) if e.name == "w:body" => break,
            Step::Open(_) => p.skip()?,
            Step::Leaf(e) if e.name == "w:body" => return Ok((String::new(), false)),
            Step::Close | Step::End => return Err("no body".into()),
            _ => {}
        }
    }
    loop {
        if out.full() {
            break;
        }
        match p.step()? {
            Step::Open(e) => {
                let el = p.subtree(e)?;
                let r = body.read(&el)?;
                r.value.iter().for_each(|d| out.write(d));
            }
            Step::Leaf(e) => {
                let r = body.read(&e)?;
                r.value.iter().for_each(|d| out.write(d));
            }
            Step::Close => break,
            Step::End => return Err("unexpected end of the XML".into()),
            _ => {}
        }
    }
    let truncated = out.full();
    let text = if truncated {
        utf16::prefix(&out.text, cap).to_string()
    } else {
        out.text
    };
    Ok((text, truncated))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(xml: &str) -> String {
        let doc = format!(
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{xml}</w:body></w:document>"#
        );
        let mut p = Parser::new(&doc);
        p.root().unwrap();
        assert!(matches!(p.step().unwrap(), Step::Open(e) if e.name == "w:body"));
        let mut b = Body::default();
        let mut out = Out {
            text: String::new(),
            units: 0,
            cap: usize::MAX - 1,
        };
        loop {
            let el = match p.step().unwrap() {
                Step::Open(e) => p.subtree(e).unwrap(),
                Step::Leaf(e) => e,
                _ => break,
            };
            b.read(&el).unwrap().value.iter().for_each(|d| out.write(d));
        }
        out.text
    }

    #[test]
    fn reads_as_mammoth_reads() {
        assert_eq!(
            body("<w:p><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t><w:br/><w:t>c</w:t></w:r></w:p>"),
            "a\tbc\n\n"
        );
        assert_eq!(
            body("<w:p><w:r><w:delText>x</w:delText><w:t>&amp;y</w:t></w:r></w:p><w:p/>"),
            "&y\n\n\n\n"
        );
        assert_eq!(
            body("<w:p><w:pPr><w:rPr><w:del/></w:rPr></w:pPr><w:r><w:t>a</w:t></w:r></w:p><w:p><w:r><w:t>b</w:t></w:r></w:p>"),
            "ab\n\n"
        );
        assert_eq!(body("<w:p><w:fldSimple><w:r><w:t>gone</w:t></w:r></w:fldSimple></w:p>"), "\n\n");
        let merged = "<w:tbl><w:tr><w:tc><w:tcPr><w:vMerge w:val=\"restart\"/></w:tcPr><w:p><w:r><w:t>top</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p><w:r><w:t>hidden</w:t></w:r></w:p></w:tc></w:tr></w:tbl>";
        assert_eq!(body(merged), "top\n\n");
    }
}
