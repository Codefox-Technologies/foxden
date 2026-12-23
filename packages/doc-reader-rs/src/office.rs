//! A deck's and a workbook's text, and what a DOCX inflates to: a port of `packages/shared/src/files/office.ts`,
//! kept close to the line so both readers answer the same. Read that file's comment for what is read and why.

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;

use crate::jsre::re;
use crate::utf16;
use crate::zip::{directory, Zip, ZipError};

pub const OFFICE_XML_BUDGET: u64 = 128 * 1024 * 1024;
pub const DOCX_XML_BUDGET: u64 = 32 * 1024 * 1024;

/// Text that stops growing past `cap` UTF-16 units (`office.ts`'s `Text`).
pub struct Text {
    out: String,
    length: usize,
    pub cap: usize,
}

impl Text {
    pub fn new(cap: usize) -> Text {
        Text {
            out: String::new(),
            length: 0,
            cap,
        }
    }
    pub fn full(&self) -> bool {
        self.length > self.cap
    }
    pub fn add(&mut self, s: &str) {
        if self.full() || s.is_empty() {
            return;
        }
        self.out.push_str(s);
        self.length += utf16::len(s);
    }
    /// The text cut at the cap, and whether it was.
    pub fn done(self) -> (String, bool) {
        let truncated = self.length > self.cap;
        let text = if truncated {
            utf16::prefix(&self.out, self.cap).to_string()
        } else {
            self.out
        };
        (text, truncated)
    }
}

struct Rx {
    entity: Regex,
    relationship: Regex,
    number_xml: Regex,
    fld: Regex,
    para_end: Regex,
    run: Regex,
    sld_id: Regex,
    slide_name: Regex,
    letters: Regex,
    rph: Regex,
    t: Regex,
    si: Regex,
    sheet: Regex,
    row: Regex,
    cell: Regex,
    v: Regex,
    breaks: Regex,
    rel_tag: Regex,
    attribute: Regex,
    rels_folder: Regex,
    tab_or_break: Regex,
}

fn rx() -> &'static Rx {
    static RX: OnceLock<Rx> = OnceLock::new();
    RX.get_or_init(|| Rx {
        entity: re(r"&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));", false),
        relationship: re(r"<Relationship\b([^>]*)>", false),
        number_xml: re(r"(\d+)\.xml$", false),
        fld: re(r"<a:fld\b[\s\S]*?<\/a:fld>", false),
        para_end: re(r"<\/a:p>|<\/p:text>", false),
        run: re(r"<(?:a:t|p:text)(?:\s[^>]*)?>([^<]*)<|<a:br\b", false),
        sld_id: re(r"<p:sldId\b([^>]*)>", false),
        slide_name: re(r"^ppt\/slides\/slide\d+\.xml$", false),
        letters: re(r"^[A-Z]+", false),
        rph: re(r"<rPh\b[\s\S]*?<\/rPh>", false),
        t: re(r"<t(?:\s[^>]*)?>([^<]*)<\/t>", false),
        si: re(r"<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)", false),
        sheet: re(r"<sheet\b([^>]*)>", false),
        row: re(r"<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)", false),
        cell: re(r"<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)", false),
        v: re(r"<v>([^<]*)<\/v>", false),
        breaks: re(r"[\t\r\n]+", false),
        rel_tag: re(r"<(?:[\w.-]+:)?Relationship\b", false),
        attribute: re(r#"([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')"#, false),
        rels_folder: re(r"(?:^|\/)_rels\/$", true),
        tab_or_break: re(r"[\t\n\r]", false),
    })
}

/// XML's five entities and character references, as `office.ts`'s `decode` (a surrogate's number gives U+FFFD).
pub fn decode(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    rx().entity
        .replace_all(s, |c: &regex::Captures| {
            if let Some(name) = c.get(3) {
                return match name.as_str() {
                    "amp" => "&",
                    "lt" => "<",
                    "gt" => ">",
                    "quot" => "\"",
                    _ => "'",
                }
                .to_string();
            }
            let code = match (c.get(1), c.get(2)) {
                (Some(d), _) => d.as_str().parse::<u32>().unwrap_or(u32::MAX),
                (_, Some(h)) => u32::from_str_radix(h.as_str(), 16).unwrap_or(u32::MAX),
                _ => u32::MAX,
            };
            char::from_u32(code).unwrap_or('\u{fffd}').to_string()
        })
        .into_owned()
}

/// `(?:^|\s)NAME="([^"]*)"`, the first one, as `office.ts`'s `attr`.
fn attr<'a>(attrs: &'a str, name: &str) -> Option<&'a str> {
    let needle = format!("{name}=\"");
    let mut from = 0;
    while let Some(i) = attrs[from..].find(&needle) {
        let at = from + i;
        let after_space = at == 0 || attrs[..at].chars().next_back().is_some_and(utf16::is_space);
        let value_start = at + needle.len();
        if after_space {
            if let Some(close) = attrs[value_start..].find('"') {
                return Some(&attrs[value_start..value_start + close]);
            }
        }
        from = at + 1;
        while !attrs.is_char_boundary(from) {
            from += 1;
        }
    }
    None
}

/// A path inside the zip from a relationship's target (`office.ts`'s `resolve`).
pub fn resolve(folder: &str, target: &str) -> String {
    if let Some(rest) = target.strip_prefix('/') {
        return rest.to_string();
    }
    let mut out: Vec<&str> = folder.split('/').filter(|s| !s.is_empty()).collect();
    for seg in target.split('/') {
        if seg == ".." {
            out.pop();
        } else if !seg.is_empty() && seg != "." {
            out.push(seg);
        }
    }
    out.join("/")
}

struct Rel {
    kind: String,
    target: String,
}

/// A part's relationships, by id, in the order a JavaScript `Map` keeps them (first set wins the place, last the value).
fn relationships(zip: &mut Zip, part: &str) -> Result<Vec<(String, Rel)>, ZipError> {
    let slash = part.rfind('/').map_or(0, |i| i + 1);
    let folder = &part[..slash];
    let xml = zip.text(&format!("{folder}_rels/{}.rels", &part[slash..]))?.unwrap_or_default();
    let mut rels: Vec<(String, Rel)> = Vec::new();
    for m in rx().relationship.captures_iter(&xml) {
        let a = m.get(1).map_or("", |g| g.as_str());
        let (Some(id), Some(target)) = (attr(a, "Id"), attr(a, "Target")) else {
            continue;
        };
        if id.is_empty() || target.is_empty() || attr(a, "TargetMode") == Some("External") {
            continue;
        }
        let rel = Rel {
            kind: attr(a, "Type").unwrap_or("").rsplit('/').next().unwrap_or("").to_string(),
            target: resolve(folder, &decode(target)),
        };
        match rels.iter_mut().find(|(k, _)| k == id) {
            Some(slot) => slot.1 = rel,
            None => rels.push((id.to_string(), rel)),
        }
    }
    Ok(rels)
}

fn get<'a>(rels: &'a [(String, Rel)], id: &str) -> Option<&'a Rel> {
    rels.iter().find(|(k, _)| k == id).map(|(_, r)| r)
}

fn by_number(name: &str) -> f64 {
    rx().number_xml.captures(name).and_then(|c| c[1].parse::<f64>().ok()).unwrap_or(0.0)
}

fn paragraphs(xml: &str) -> Vec<String> {
    let stripped = rx().fld.replace_all(xml, "");
    let mut lines = Vec::new();
    for p in rx().para_end.split(&stripped) {
        let mut line = String::new();
        for m in rx().run.captures_iter(p) {
            match m.get(1) {
                None => line.push('\n'),
                Some(t) => line.push_str(&decode(t.as_str())),
            }
        }
        let trimmed = utf16::trim(&line);
        if !trimmed.is_empty() {
            lines.push(trimmed.to_string());
        }
    }
    lines
}

fn deck(zip: &mut Zip, text: &mut Text) -> Result<(), ZipError> {
    let rels = relationships(zip, "ppt/presentation.xml")?;
    let presentation = zip.text("ppt/presentation.xml")?.unwrap_or_default();
    let order: Vec<String> = rx()
        .sld_id
        .captures_iter(&presentation)
        .filter_map(|m| get(&rels, attr(m.get(1).map_or("", |g| g.as_str()), "r:id").unwrap_or("")).map(|r| r.target.clone()))
        .filter(|t| !t.is_empty() && zip.has(t))
        .collect();
    let slides = if order.is_empty() {
        let mut named: Vec<String> = zip.order.iter().filter(|n| rx().slide_name.is_match(n)).cloned().collect();
        named.sort_by(|a, b| by_number(a).partial_cmp(&by_number(b)).unwrap_or(std::cmp::Ordering::Equal));
        named
    } else {
        order
    };
    for (i, slide) in slides.iter().enumerate() {
        if text.full() {
            break;
        }
        let own = relationships(zip, slide)?;
        let of = |zip: &mut Zip, types: &[&str]| -> Result<Vec<String>, ZipError> {
            let mut out = Vec::new();
            for (_, r) in own.iter().filter(|(_, r)| types.contains(&r.kind.as_str())) {
                out.extend(paragraphs(&zip.text(&r.target)?.unwrap_or_default()));
            }
            Ok(out)
        };
        let mut body = paragraphs(&zip.text(slide)?.unwrap_or_default());
        body.extend(of(zip, &["diagramData", "chart"])?);
        let notes = of(zip, &["notesSlide"])?;
        let comments = of(zip, &["comments", "modernComment"])?;
        text.add(&format!("{}## Slide {}\n", if i > 0 { "\n" } else { "" }, i + 1));
        if !body.is_empty() {
            text.add(&format!("{}\n", body.join("\n")));
        }
        if !notes.is_empty() {
            text.add(&format!("\nNotes:\n{}\n", notes.join("\n")));
        }
        if !comments.is_empty() {
            text.add(&format!("\nComments:\n{}\n", comments.join("\n")));
        }
    }
    Ok(())
}

/// A column's index from a cell reference ("C7" is 2), saturating where JavaScript would lose precision; `None`
/// for a reference with no column letters (JavaScript's -1).
fn column(reference: &str) -> Option<u64> {
    let mut n: u64 = 0;
    if let Some(m) = rx().letters.find(reference) {
        for b in m.as_str().bytes() {
            n = n.saturating_mul(26).saturating_add((b - 64) as u64);
        }
    }
    n.checked_sub(1)
}

fn runs(xml: &str) -> String {
    let stripped = rx().rph.replace_all(xml, "");
    rx().t.captures_iter(&stripped).map(|m| decode(&m[1])).collect()
}

/// `Number(raw)` as an index into an array: `Some(i)` only where JavaScript's lookup would find element `i`.
fn js_index(raw: Option<&str>, len: usize) -> Option<usize> {
    let s = utf16::trim(raw?);
    let n: f64 = if s.is_empty() {
        0.0
    } else if let Some(h) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        u64::from_str_radix(h, 16).ok()? as f64
    } else if let Some(o) = s.strip_prefix("0o").or_else(|| s.strip_prefix("0O")) {
        u64::from_str_radix(o, 8).ok()? as f64
    } else if let Some(b) = s.strip_prefix("0b").or_else(|| s.strip_prefix("0B")) {
        u64::from_str_radix(b, 2).ok()? as f64
    } else if s
        .bytes()
        .all(|c| c.is_ascii_digit() || matches!(c, b'.' | b'e' | b'E' | b'+' | b'-'))
    {
        s.parse().ok()?
    } else {
        return None;
    };
    (n >= 0.0 && n.fract() == 0.0 && n < len as f64).then_some(n as usize)
}

fn workbook(zip: &mut Zip, text: &mut Text) -> Result<(), ZipError> {
    let shared_xml = zip.text("xl/sharedStrings.xml")?.unwrap_or_default();
    let shared: Vec<String> = rx()
        .si
        .captures_iter(&shared_xml)
        .map(|m| runs(m.get(1).map_or("", |g| g.as_str())))
        .collect();
    drop(shared_xml);
    let rels = relationships(zip, "xl/workbook.xml")?;
    let book = zip.text("xl/workbook.xml")?.unwrap_or_default();
    let sheets: Vec<(String, bool, Option<String>)> = rx()
        .sheet
        .captures_iter(&book)
        .map(|m| {
            let a = m.get(1).map_or("", |g| g.as_str());
            (
                decode(attr(a, "name").unwrap_or("Sheet")),
                attr(a, "state").unwrap_or("visible") != "visible",
                get(&rels, attr(a, "r:id").unwrap_or("")).map(|r| r.target.clone()),
            )
        })
        .collect();
    for (i, (name, hidden, part)) in sheets.iter().enumerate() {
        let Some(part) = part else { continue };
        if text.full() {
            continue;
        }
        text.add(&format!(
            "{}## Sheet: {}{}\n",
            if i > 0 { "\n" } else { "" },
            name,
            if *hidden { " (hidden)" } else { "" }
        ));
        let xml = zip.text(part)?.unwrap_or_default();
        for row in rx().row.captures_iter(&xml) {
            if text.full() {
                break;
            }
            let mut line = String::new();
            let mut line_units = 0usize;
            let mut prev: Option<u64> = None;
            for c in rx().cell.captures_iter(row.get(1).map_or("", |g| g.as_str())) {
                // A line past the cap is cut at it anyway; stop building it, so a reference thousands of columns
                // out cannot make this allocate what the text will never keep.
                if line_units > text.cap {
                    break;
                }
                let a = c.get(1).map_or("", |g| g.as_str());
                let next = prev.map_or(0, |p| p + 1);
                let at = attr(a, "r").and_then(column).map_or(next, |c| c.max(next));
                let inner = c.get(2).map_or("", |g| g.as_str());
                let raw = rx().v.captures(inner).map(|m| m.get(1).map_or("", |g| g.as_str()));
                let value = match attr(a, "t") {
                    Some("s") => js_index(raw, shared.len()).map(|i| shared[i].clone()).unwrap_or_default(),
                    Some("inlineStr") => runs(inner),
                    Some("b") => match raw {
                        Some("1") => "TRUE".into(),
                        Some("0") => "FALSE".into(),
                        _ => String::new(),
                    },
                    _ => decode(raw.unwrap_or("")),
                };
                if value.is_empty() {
                    continue;
                }
                let tabs = prev.map_or(at, |p| at - p);
                let tabs = usize::try_from(tabs)
                    .unwrap_or(usize::MAX)
                    .min(text.cap + 1 - line_units.min(text.cap + 1));
                line.extend(std::iter::repeat_n('\t', tabs));
                let cleaned = rx().breaks.replace_all(&value, " ");
                line_units += tabs + utf16::len(&cleaned);
                line.push_str(&cleaned);
                prev = Some(at);
            }
            if !line.is_empty() {
                line.push('\n');
                text.add(&line);
            }
        }
    }
    Ok(())
}

pub enum OfficeError {
    TooLarge,
    Unreadable(String),
}

impl From<ZipError> for OfficeError {
    fn from(e: ZipError) -> Self {
        match e {
            ZipError::TooLarge => OfficeError::TooLarge,
            ZipError::Unreadable(s) => OfficeError::Unreadable(s),
        }
    }
}

/// The text of a deck (`pptx`) or a workbook, cut at `max_chars`.
pub fn office_text(bytes: &[u8], pptx: bool, max_chars: usize) -> Result<(String, bool), OfficeError> {
    let mut zip = Zip::open(bytes, OFFICE_XML_BUDGET).ok_or_else(|| OfficeError::Unreadable("not a zip this reads".into()))?;
    let mut text = Text::new(max_chars);
    if pptx {
        deck(&mut zip, &mut text)?;
    } else {
        workbook(&mut zip, &mut text)?;
    }
    Ok(text.done())
}

const MEDIA_TYPES: [&str; 4] = ["image", "media", "video", "audio"];

fn canon(path: &str) -> String {
    resolve("", path.trim_start_matches('/')).to_lowercase()
}

/// `decodeURIComponent`, or `None` where it would throw.
fn decode_uri_component(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let h = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(h, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn keys(path: &str) -> [String; 2] {
    let decoded = decode_uri_component(path).unwrap_or_else(|| path.to_string());
    [canon(path), canon(&decoded)]
}

fn relationship_tags(xml: &str) -> Vec<&str> {
    let mut tags = Vec::new();
    let b = xml.as_bytes();
    let mut pos = 0;
    while let Some(m) = rx().rel_tag.find_at(xml, pos) {
        let mut i = m.end();
        let mut quote = 0u8;
        while i < b.len() {
            let c = b[i];
            if quote != 0 {
                if c == quote {
                    quote = 0;
                }
            } else if c == b'"' || c == b'\'' {
                quote = c;
            } else if c == b'>' {
                break;
            }
            i += 1;
        }
        if i >= b.len() {
            break;
        }
        tags.push(&xml[m.end()..i]);
        pos = i + 1;
    }
    tags
}

fn xml_targets(rels_name: &str, xml: &str) -> Vec<String> {
    let mut folder = rels_name[..rels_name.rfind('/').map_or(0, |i| i + 1)].to_string();
    if rx().rels_folder.is_match(&folder) {
        folder.truncate(folder.len() - "_rels/".len());
    }
    let mut out = Vec::new();
    for tag in relationship_tags(xml) {
        let mut targets: Vec<String> = Vec::new();
        let mut types: Vec<String> = Vec::new();
        for m in rx().attribute.captures_iter(tag) {
            let raw = m.get(2).or(m.get(3)).map_or("", |g| g.as_str());
            let both = [decode(raw), decode(&rx().tab_or_break.replace_all(raw, " "))];
            match &m[1] {
                "Target" => targets.extend(both),
                "Type" => types.extend(both),
                _ => {}
            }
        }
        if !types.is_empty()
            && types
                .iter()
                .all(|t| MEDIA_TYPES.contains(&utf16::trim(t).rsplit('/').next().unwrap_or("")))
        {
            continue;
        }
        for target in targets {
            let path = if target.starts_with('/') {
                target
            } else {
                format!("{folder}{target}")
            };
            out.extend(keys(&path));
        }
    }
    out
}

pub enum Inflation {
    Within,
    TooLarge,
    Unreadable,
}

/// What a DOCX inflates to, measured, never trusted from the zip's claims (`office.ts`'s `docxInflation`).
pub fn docx_inflation(bytes: &[u8], budget: u64) -> Inflation {
    let Some((order, parts)) = directory(bytes) else {
        return Inflation::Unreadable;
    };
    if parts.values().any(|e| e.ambiguous) {
        return Inflation::Unreadable;
    }
    let mut zip = Zip {
        bytes,
        order,
        parts,
        left: budget + bytes.len() as u64,
    };
    let names: Vec<(String, String)> = zip.order.iter().map(|n| (n.clone(), canon(n))).collect();
    let run = |zip: &mut Zip| -> Result<bool, ZipError> {
        let mut xml: u64 = 0;
        let mut as_xml: HashSet<String> = HashSet::new();
        for (name, key) in &names {
            if !key.ends_with(".rels") {
                continue;
            }
            let rels = zip.raw(name)?.unwrap_or_default();
            xml += rels.len() as u64;
            if xml > budget {
                return Ok(false);
            }
            as_xml.extend(xml_targets(name, &String::from_utf8_lossy(&rels)));
        }
        for (name, key) in &names {
            if key.ends_with(".rels") {
                continue;
            }
            let size = zip.raw(name)?.map_or(0, |v| v.len()) as u64;
            if key.ends_with(".xml") || keys(name).iter().any(|k| as_xml.contains(k)) {
                xml += size;
                if xml > budget {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    };
    match run(&mut zip) {
        Ok(true) => Inflation::Within,
        Ok(false) | Err(ZipError::TooLarge) => Inflation::TooLarge,
        Err(ZipError::Unreadable(_)) => Inflation::Unreadable,
    }
}
