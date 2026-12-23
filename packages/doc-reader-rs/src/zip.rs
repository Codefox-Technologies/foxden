//! A zip's parts, read the way `office.ts` reads them: the central directory checked against every bound before
//! it is trusted (and against what JSZip, Mammoth's reader, would make of it), and every part inflated under a
//! budget that the zip's own claimed sizes never raise.

use std::collections::HashMap;

pub struct Entry {
    pub method: u16,
    pub compressed: u64,
    pub offset: u64,
    /// Another zip reader may call this part by another name (`office.ts`'s `Entry.ambiguous`).
    pub ambiguous: bool,
}

/// Why a part could not be read.
#[derive(Debug)]
pub enum ZipError {
    /// Inflating it would take the file past its budget: the caller answers "too large".
    TooLarge,
    /// Anything else: damaged, inconsistent, or compressed in a way this does not read.
    Unreadable(String),
}

const MAGIC16: u16 = 0xffff;
const MAGIC32: u32 = 0xffff_ffff;

fn u16le(z: &[u8], at: usize) -> Option<u16> {
    z.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]]))
}
fn u32le(z: &[u8], at: usize) -> Option<u32> {
    z.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}
/// An eight-byte value; `None` past what a JavaScript number holds exactly, as `office.ts`'s `u64` answers -1.
fn u64le(z: &[u8], at: usize) -> Option<u64> {
    let b = z.get(at..at + 8)?;
    let n = u64::from_le_bytes(b.try_into().ok()?);
    (n < (1u64 << 53)).then_some(n)
}

/// The parts by name, from the central directory (ZIP64 included); `None` for bytes that are not a zip this reads.
/// A line-for-line port of `directory` in `office.ts`: see its comment for why each check is there.
pub fn directory(zip: &[u8]) -> Option<(Vec<String>, HashMap<String, Entry>)> {
    if zip.len() < 22 {
        return None;
    }
    let mut end = None;
    let lowest = zip.len().saturating_sub(22 + 0xffff);
    let mut i = zip.len() - 22;
    loop {
        if u32le(zip, i)? == 0x0605_4b50 {
            end = Some(i);
            break;
        }
        if i == lowest {
            break;
        }
        i -= 1;
    }
    let end = end?;
    let mut count = u16le(zip, end + 10)? as u64;
    let mut size = u32le(zip, end + 12)? as u64;
    let mut at = u32le(zip, end + 16)? as u64;
    let mut limit = end as u64;
    let zip64 = [4, 6, 8, 10].iter().any(|o| u16le(zip, end + o) == Some(MAGIC16)) || size == MAGIC32 as u64 || at == MAGIC32 as u64;
    if zip64 {
        if end < 20 {
            return None;
        }
        let locator = end - 20;
        let last = zip.windows(4).rposition(|w| w == [0x50, 0x4b, 0x06, 0x07]);
        if last != Some(locator) || u32le(zip, locator + 4)? != 0 || u32le(zip, locator + 16)? > 1 {
            return None;
        }
        let record = u64le(zip, locator + 8)?;
        if record + 56 > locator as u64 {
            return None;
        }
        let r = record as usize;
        if u32le(zip, r)? != 0x0606_4b50 || u64le(zip, r + 4)? != locator as u64 - record - 12 {
            return None;
        }
        if u32le(zip, r + 16)? != 0 || u32le(zip, r + 20)? != 0 {
            return None;
        }
        count = u64le(zip, r + 32)?;
        size = u64le(zip, r + 40)?;
        at = u64le(zip, r + 48)?;
        if u64le(zip, r + 24)? != count {
            return None;
        }
        limit = record;
    }
    if at + size != limit || count.checked_mul(46)? > size {
        return None;
    }
    let limit = limit as usize;
    let mut at = at as usize;
    let mut order = Vec::new();
    let mut parts = HashMap::new();
    for _ in 0..count {
        if at + 46 > limit || u32le(zip, at)? != 0x0201_4b50 {
            return None;
        }
        let name_end = at + 46 + u16le(zip, at + 28)? as usize;
        let extra_end = name_end + u16le(zip, at + 30)? as usize;
        let next = extra_end + u16le(zip, at + 32)? as usize;
        if next > limit {
            return None;
        }
        let mut zip64_at: Option<(usize, usize)> = None;
        let mut unicode_path = false;
        let mut p = name_end;
        while p + 4 < extra_end {
            let id = u16le(zip, p)?;
            let field_end = p + 4 + u16le(zip, p + 2)? as usize;
            if field_end > extra_end {
                return None;
            }
            if id == 0x0001 {
                zip64_at = Some((p + 4, field_end));
            }
            if id == 0x7075 {
                unicode_path = true;
            }
            p = field_end;
        }
        let mut field = || -> Option<u64> {
            let (start, stop) = zip64_at?;
            if start + 8 > stop {
                return None;
            }
            zip64_at = Some((start + 8, stop));
            u64le(zip, start)
        };
        if u32le(zip, at + 24)? == MAGIC32 {
            field()?;
        }
        let mut compressed = u32le(zip, at + 20)? as u64;
        if compressed == MAGIC32 as u64 {
            compressed = field()?;
        }
        let mut offset = u32le(zip, at + 42)? as u64;
        if offset == MAGIC32 as u64 {
            offset = field()?;
        }
        let raw = &zip[at + 46..name_end];
        let name = String::from_utf8_lossy(raw).into_owned();
        let utf8 = u16le(zip, at + 8)? & 0x0800 != 0;
        let ambiguous = (!utf8 && unicode_path) || name.as_bytes() != raw;
        let method = u16le(zip, at + 10)?;
        if parts
            .insert(
                name.clone(),
                Entry {
                    method,
                    compressed,
                    offset,
                    ambiguous,
                },
            )
            .is_none()
        {
            order.push(name);
        }
        at = next;
    }
    (at == limit).then_some((order, parts))
}

/// A zip whose parts are inflated under one shared budget (`left`).
pub struct Zip<'a> {
    pub bytes: &'a [u8],
    pub order: Vec<String>,
    pub parts: HashMap<String, Entry>,
    pub left: u64,
}

impl<'a> Zip<'a> {
    pub fn open(bytes: &'a [u8], budget: u64) -> Option<Zip<'a>> {
        let (order, parts) = directory(bytes)?;
        Some(Zip {
            bytes,
            order,
            parts,
            left: budget,
        })
    }

    pub fn has(&self, name: &str) -> bool {
        self.parts.contains_key(name)
    }

    /// A part as text (lossy UTF-8, as Node's `toString("utf8")`), or `None` when there is no such part.
    pub fn text(&mut self, name: &str) -> Result<Option<String>, ZipError> {
        Ok(self.raw(name)?.map(|b| match String::from_utf8(b) {
            Ok(s) => s,
            Err(e) => String::from_utf8_lossy(e.as_bytes()).into_owned(),
        }))
    }

    /// A part's bytes, inflated under what is left of the budget, or `None` when there is no such part.
    pub fn raw(&mut self, name: &str) -> Result<Option<Vec<u8>>, ZipError> {
        let Some(e) = self.parts.get(name) else { return Ok(None) };
        let bad = |why: &str| ZipError::Unreadable(format!("{name}: {why}"));
        let at = usize::try_from(e.offset).map_err(|_| bad("not a zip entry"))?;
        if at + 30 > self.bytes.len() || u32le(self.bytes, at) != Some(0x0403_4b50) {
            return Err(bad("not a zip entry"));
        }
        let start = at + 30 + u16le(self.bytes, at + 26).unwrap_or(0) as usize + u16le(self.bytes, at + 28).unwrap_or(0) as usize;
        let stop = start as u64 + e.compressed;
        if stop > self.bytes.len() as u64 {
            return Err(bad("runs past the end of the zip"));
        }
        let data = &self.bytes[start..stop as usize];
        if self.left < 1 {
            return Err(ZipError::TooLarge);
        }
        let out = match e.method {
            0 => data.to_vec(),
            8 => {
                let cap = usize::try_from(self.left).unwrap_or(usize::MAX);
                match miniz_oxide::inflate::decompress_to_vec_with_limit(data, cap) {
                    Ok(v) => v,
                    Err(err) if err.status == miniz_oxide::inflate::TINFLStatus::HasMoreOutput => return Err(ZipError::TooLarge),
                    Err(err) => return Err(bad(&format!("does not inflate ({:?})", err.status))),
                }
            }
            m => return Err(bad(&format!("compressed in a way this does not read ({m})"))),
        };
        if out.len() as u64 > self.left {
            return Err(ZipError::TooLarge);
        }
        self.left -= out.len() as u64;
        Ok(Some(out))
    }
}
