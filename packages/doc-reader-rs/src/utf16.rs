//! JavaScript's string arithmetic, which the Node reader's caps and offsets are written in: a length is UTF-16
//! code units, `\s` and `trim` are Unicode whitespace, `\b` is ASCII.

/// UTF-16 length of `s`, as `String.prototype.length` counts it.
pub fn len(s: &str) -> usize {
    if s.is_ascii() {
        return s.len();
    }
    s.chars().map(char::len_utf16).sum()
}

/// The longest prefix of `s` that is at most `units` UTF-16 code units: `s.slice(0, units)`, except that a
/// surrogate pair the cut would split is left out whole (JavaScript would keep a lone high surrogate).
pub fn prefix(s: &str, units: usize) -> &str {
    if s.is_ascii() {
        return &s[..units.min(s.len())];
    }
    let mut n = 0;
    for (i, c) in s.char_indices() {
        if n + c.len_utf16() > units {
            return &s[..i];
        }
        n += c.len_utf16();
    }
    s
}

/// The byte offset of UTF-16 unit `units` in `s` (rounded down to a character), or `s.len()`.
pub fn byte_at(s: &str, units: usize) -> usize {
    prefix(s, units).len()
}

/// JavaScript's `\s` (and what `trim` removes).
pub fn is_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

pub fn trim(s: &str) -> &str {
    s.trim_matches(is_space)
}

pub fn trim_start(s: &str) -> &str {
    s.trim_start_matches(is_space)
}

/// A character class body matching JavaScript's `\s`, for use inside `[...]` in a pattern.
pub const SPACE_CLASS: &str = r"\t\n\x0B\x0C\r    -     　﻿";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_and_cuts_as_javascript_does() {
        assert_eq!(len("a\u{1F600}b"), 4);
        assert_eq!(prefix("a\u{1F600}b", 2), "a");
        assert_eq!(prefix("a\u{1F600}b", 3), "a\u{1F600}");
        assert_eq!(prefix("abc", 10), "abc");
        assert_eq!(trim("\u{feff} x \n"), "x");
    }
}
