//! JavaScript regular expressions (no `u` flag) as `regex` crate patterns, so the Node reader's patterns can be
//! carried over as they are written: `\b` is an ASCII word boundary, `\s` JavaScript's whitespace, `.` stops at
//! a line terminator, `\w` and `\d` are ASCII. Lookaround is not translated (the `regex` crate has none): the two
//! patterns that use it are matched without it and checked by hand (`credentials.rs`).
//!
//! Known difference: with the `i` flag, the `regex` crate folds case by Unicode's rules, so the Kelvin sign and
//! the long s match `k` and `s`, which JavaScript without the `u` flag does not.

use regex::{Regex, RegexBuilder};

use crate::utf16::SPACE_CLASS;

pub fn translate(js: &str) -> String {
    // `[\s\S]` is any character: held as a private-use mark through the loop, so its `.` is not rewritten.
    let js = js.replace(r"[\s\S]", "\u{E000}");
    let mut out = String::with_capacity(js.len() * 2);
    let mut in_class = false;
    let mut chars = js.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                let Some(e) = chars.next() else { break };
                match (e, in_class) {
                    ('b', false) => out.push_str(r"(?-u:\b)"),
                    ('s', false) => out.push_str(&format!("[{SPACE_CLASS}]")),
                    ('s', true) => out.push_str(SPACE_CLASS),
                    ('w', false) => out.push_str("[A-Za-z0-9_]"),
                    ('w', true) => out.push_str("A-Za-z0-9_"),
                    ('d', false) => out.push_str("[0-9]"),
                    ('d', true) => out.push_str("0-9"),
                    ('/', _) => out.push('/'),
                    (e, _) => {
                        out.push('\\');
                        out.push(e);
                    }
                }
            }
            '[' if !in_class => {
                in_class = true;
                out.push('[');
                if chars.peek() == Some(&'^') {
                    out.push(chars.next().unwrap());
                }
                // A `]` first in a class is a literal in neither dialect's sense here; none of the patterns has one.
            }
            ']' if in_class => {
                in_class = false;
                out.push(']');
            }
            '.' if !in_class => out.push_str(r"[^\n\r\u2028\u2029]"),
            '\u{E000}' => out.push_str("(?s:.)"),
            c => out.push(c),
        }
    }
    out
}

/// A JavaScript pattern, compiled; `i` is the `i` flag.
pub fn re(js: &str, i: bool) -> Regex {
    let pat = translate(js);
    RegexBuilder::new(&pat)
        .case_insensitive(i)
        .size_limit(1 << 28)
        .dfa_size_limit(1 << 26)
        .build()
        .unwrap_or_else(|e| panic!("pattern {js:?}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_as_javascript_does() {
        assert!(re(r"\bab\b", false).is_match("é ab"));
        assert!(re(r"a\sb", false).is_match("a\u{feff}b"));
        assert!(!re(r"^a.b$", false).is_match("a\u{2028}b"));
        assert!(re(r"<x[\s\S]*?<\/x>", false).is_match("<x>\n</x>"));
        assert!(re(r"[^\s|]{2}", false).is_match("ab"));
    }
}
