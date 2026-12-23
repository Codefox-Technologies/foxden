//! Does this text carry a live credential? A port of `packages/shared/src/files/credentials.ts`, kept line for
//! line so that both readers find the same things on the same lines; read that file's comment for what each
//! shape is for and why it is narrow. Offsets here are bytes of the UTF-8 text; the windows a long line is read
//! in are cut by UTF-16 units, as the Node reader cuts them.

use std::sync::OnceLock;

use regex::Regex;
use serde::Serialize;

use crate::jsre::re;
use crate::utf16;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Hit {
    pub kind: &'static str,
    pub line: usize,
}

pub const REDACTED: &str = "[credential removed]";

const WINDOW: usize = 4096;
const OVERLAP: usize = 256;

fn looks_random(token: &str) -> bool {
    let mut set: Vec<char> = token.chars().collect();
    set.sort_unstable();
    set.dedup();
    token.bytes().any(|b| b.is_ascii_digit()) && token.bytes().any(|b| b.is_ascii_alphabetic()) && set.len() >= 8
}

struct Rx {
    placeholder: Regex,
    env_reference: Regex,
    secret_header: Regex,
    short_header: Regex,
    separator_row: Regex,
    end_fence: Regex,
    openai_prefix: Regex,
}

const PASSWORD_WORD: &str = "(?:password|passwd|passwort|kennwort|wachtwoord|contrase(?:n|\u{f1})a|senha|passcode|passphrase|pwd)";

fn rx() -> &'static Rx {
    static RX: OnceLock<Rx> = OnceLock::new();
    RX.get_or_init(|| Rx {
        placeholder: re(r"^(?:x+|\*+|\.+|-+|#+|changeme|change_me|password|passwd|secret|example|sample|redacted|hidden|none|null|undefined|todo|tbd|n\/a|your[_-]?\w*|<[^>]*>|\[[^\]]*\]|\{\{.*\}\}|\$\{.*\}|\$[A-Z_][A-Z0-9_]*|%[A-Z_]+%)$", true),
        env_reference: re(r"^(?:process\.env|os\.environ|os\.getenv|getenv|env\(|ENV\[|\$\{|\$\(|\$[A-Za-z_])", false),
        secret_header: re(&format!(r"^(?:[a-z ]{{0,24}} )?(?:{PASSWORD_WORD}|pass|secret|api[ _-]?key|secret[ _-]?key|access[ _-]?key|token)$"), true),
        short_header: re(r"^(?:[a-z ]{0,24} )?pass$", true),
        separator_row: re(r"^:?-{2,}:?$", false),
        end_fence: re(r"-----END [A-Z0-9 ]{0,100}-----", false),
        openai_prefix: re(r"^sk-(?:proj-|svcacct-|admin-)?", false),
    })
}

fn classes(value: &str) -> usize {
    let b = value.as_bytes();
    [
        b.iter().any(u8::is_ascii_lowercase),
        b.iter().any(u8::is_ascii_uppercase),
        b.iter().any(u8::is_ascii_digit),
        value.chars().any(|c| !c.is_ascii_alphanumeric()),
    ]
    .iter()
    .filter(|x| **x)
    .count()
}

fn plausible_secret(value: &str) -> bool {
    let n = utf16::len(value);
    if n < 8 || rx().placeholder.is_match(value) || rx().env_reference.is_match(value) {
        return false;
    }
    classes(value) >= 2 || n >= 16
}

fn plausible_password(value: &str) -> bool {
    let n = utf16::len(value);
    if n < 6 || rx().placeholder.is_match(value) || rx().env_reference.is_match(value) || value.starts_with('(') {
        return false;
    }
    classes(value) >= 2 || n >= 12
}

fn plausible_after_short_label(value: &str) -> bool {
    plausible_password(value) && value.chars().any(|c| !c.is_ascii_alphabetic())
}

#[derive(Clone, Copy)]
enum Accept {
    Any,
    Classes3,
    RandomAfter(usize),
    RandomAfterUpper(usize),
    OpenAi,
    Random,
    Secret,
    Password,
    ShortLabel,
}

/// What the regex crate cannot say: the lookahead after a match.
#[derive(Clone, Copy)]
enum Ahead {
    None,
    /// `(?![A-Za-z0-9/+])` after the match.
    NotBase64Char,
    /// `(?!ant-)` three bytes into the match.
    NotAnt,
}

struct Shape {
    kind: &'static str,
    /// The pattern in JavaScript's syntax and its `i` flag, compiled the first time a line could match it.
    js: String,
    i: bool,
    re: OnceLock<Regex>,
    group: usize,
    accept: Accept,
    ahead: Ahead,
    /// Words one of which every match holds (ASCII case aside): a line with none of them is not searched.
    needles: &'static [&'static str],
}

impl Shape {
    fn re(&self) -> &Regex {
        self.re.get_or_init(|| re(&self.js, self.i))
    }
}

const PASSWORD_NEEDLES: &[&str] = &[
    "password",
    "passwd",
    "passwort",
    "kennwort",
    "wachtwoord",
    "contrase",
    "senha",
    "passcode",
    "passphrase",
    "pwd",
];

fn shapes() -> &'static [Shape] {
    static SHAPES: OnceLock<Vec<Shape>> = OnceLock::new();
    SHAPES.get_or_init(|| {
        let s = |kind, needles, js: &str, i, group, accept| Shape { kind, js: js.to_string(), i, re: OnceLock::new(), group, accept, ahead: Ahead::None, needles };
        let pw = PASSWORD_WORD;
        let pwn = PASSWORD_NEEDLES;
        let short: &'static [&'static str] = &["pass", "pw"];
        vec![
            s("private-key", &["-----BEGIN "], r"-----BEGIN (?:[A-Z0-9]{1,20} ){0,4}PRIVATE KEY(?: BLOCK)?-----", false, 0, Accept::Any),
            s("aws-access-key-id", &["AKIA", "ASIA"], r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", false, 0, Accept::Any),
            Shape {
                ahead: Ahead::NotBase64Char,
                ..s("aws-secret-key", &["secret"], r#"\b(?:aws[_ -]?)?secret[_ -]?access[_ -]?key["']?[ \t]*[:=]?[ \t]*["']?([A-Za-z0-9/+]{40})"#, true, 1, Accept::Classes3)
            },
            s("github-token", &["ghp_", "gho_", "ghu_", "ghs_", "ghr_"], r"\bgh[pousr]_([A-Za-z0-9]{20,255})\b", false, 0, Accept::RandomAfter(4)),
            s("github-token", &["github_pat_"], r"\bgithub_pat_([A-Za-z0-9_]{22,255})\b", false, 0, Accept::RandomAfter(11)),
            s("gitlab-token", &["glpat-"], r"\bglpat-([A-Za-z0-9_-]{20,255})\b", false, 0, Accept::RandomAfter(6)),
            s("slack-token", &["xox"], r"\bxox[baprse]-[A-Za-z0-9-]{10,255}", false, 0, Accept::RandomAfter(5)),
            s("slack-webhook", &["hooks.slack.com"], r"https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{1,20}\/B[A-Z0-9]{1,20}\/[A-Za-z0-9]{16,64}", false, 0, Accept::Any),
            s("stripe-key", &["sk_live_", "sk_test_", "rk_live_", "rk_test_"], r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,255}\b", false, 0, Accept::RandomAfter(8)),
            s("anthropic-key", &["sk-ant-"], r"\bsk-ant-[A-Za-z0-9_-]{20,255}", false, 0, Accept::RandomAfter(7)),
            Shape { ahead: Ahead::NotAnt, ..s("openai-key", &["sk-"], r"\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,255}", false, 0, Accept::OpenAi) },
            s("google-api-key", &["AIza"], r"\bAIza[0-9A-Za-z_-]{35}\b", false, 0, Accept::Any),
            s("sendgrid-key", &["SG."], r"\bSG\.[A-Za-z0-9_-]{16,128}\.[A-Za-z0-9_-]{16,128}", false, 0, Accept::Any),
            s("npm-token", &["npm_"], r"\bnpm_[A-Za-z0-9]{36}\b", false, 0, Accept::RandomAfter(4)),
            s("resend-key", &["re_"], r"\bre_[A-Za-z0-9_]{20,128}\b", false, 0, Accept::RandomAfterUpper(3)),
            s("shopify-token", &["shpat_", "shpss_", "shpca_", "shppa_"], r"\bshp(?:at|ss|ca|pa)_[a-fA-F0-9]{32}\b", false, 0, Accept::Any),
            s("huggingface-token", &["hf_"], r"\bhf_[A-Za-z0-9]{30,64}\b", false, 0, Accept::RandomAfter(3)),
            s("digitalocean-token", &["_v1_"], r"\bdo[por]_v1_[a-f0-9]{64}\b", false, 0, Accept::Any),
            // `{10,4096}` is `{10,}` here: a window is at most 4096 UTF-16 units, so no run in it is longer.
            s("jwt", &["eyJ"], r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}", false, 0, Accept::Any),
            s("bearer-token", &["authorization"], r#"\bauthorization"?[ \t]{0,8}[:=][ \t]{0,8}"?[ \t]{0,8}bearer[ \t]{1,8}([A-Za-z0-9._~+/=-]{20,})"#, true, 1, Accept::Random),
            s("url-password", &["://"], r#"\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/@:"']{1,256}:([^\s/@"']{1,256})@[^\s/]"#, true, 1, Accept::Secret),
            s("password-assignment", pwn, &format!(r#"(?:^|[\s"'{{,;(])[A-Za-z0-9_.-]{{0,64}}?{pw}["']?[ \t]{{0,8}}[:=][ \t]{{0,8}}["']?([^\s"',;]{{1,512}})"#), true, 1, Accept::Password),
            s("password-assignment", short, r#"(?:^|[\s"'{,;(])(?:pass|pw)["']?[ \t]{0,8}[:=][ \t]{0,8}["']?([^\s"',;]{1,512})"#, true, 1, Accept::ShortLabel),
            s("password-assignment", pwn, &format!(r"^[ \t|]{{0,8}}{pw}(?: {{2,32}}|\t{{1,8}}| {{0,8}}\| {{0,8}})([^\s|]{{1,512}})"), true, 1, Accept::Password),
            s("password-assignment", short, r"^[ \t|]{0,8}(?:pass|pw)(?: {2,32}|\t{1,8}| {0,8}\| {0,8})([^\s|]{1,512})", true, 1, Accept::ShortLabel),
            s("password-assignment", pwn, &format!(r#"\b{pw}[ \t]{{1,8}}(?:is|was|will be)[ \t]{{1,8}}["'`]?([^\s"'`]{{0,511}}[A-Za-z0-9!#$%&*@^~])"#), true, 1, Accept::Password),
            s("password-assignment", &["login", "credential", "creds"], r"\b(?:logins?|credentials?|creds)\b[^:\n]{0,24}:[ \t]{0,8}[^\s/]{1,256}[ \t]{1,8}\/[ \t]{1,8}([^\s]{1,512})", true, 1, Accept::Password),
            s(
                "secret-assignment",
                &["secret", "key", "token"],
                r#"(?:^|[\s"'{,;(])[A-Za-z0-9_.-]{0,64}?(?:secret|(?:secret|signing|encryption|api|access|private)[_-]?key|apikey|token)["']?[ \t]{0,8}[:=][ \t]{0,8}["']?([^\s"',;]{1,512})"#,
                true,
                1,
                Accept::Secret,
            ),
        ]
    })
}

fn accepts(accept: Accept, v: &str) -> bool {
    let after = |n: usize| v.get(n..).unwrap_or("");
    match accept {
        Accept::Any => true,
        Accept::Classes3 => classes(v) >= 3,
        Accept::RandomAfter(n) => looks_random(after(n)),
        Accept::RandomAfterUpper(n) => looks_random(after(n)) && v.bytes().any(|b| b.is_ascii_uppercase()),
        Accept::OpenAi => looks_random(&rx().openai_prefix.replace(v, "")),
        Accept::Random => looks_random(v),
        Accept::Secret => plausible_secret(v),
        Accept::Password => plausible_password(v),
        Accept::ShortLabel => plausible_after_short_label(v),
    }
}

#[derive(Clone, Copy)]
struct Column {
    at: usize,
    short: bool,
    worded: bool,
}

fn plausible_cell(text: &str, column: Column) -> bool {
    if text.chars().any(utf16::is_space) && (column.short || column.worded) {
        return false;
    }
    if column.short {
        plausible_after_short_label(text)
    } else {
        plausible_password(text)
    }
}

struct Found {
    kind: &'static str,
    line: usize,
    start: usize,
    end: usize,
}

fn delimiter_of(line: &str) -> Option<u8> {
    let b = line.as_bytes();
    if b.contains(&b'\t') {
        Some(b'\t')
    } else if b.iter().filter(|c| **c == b'|').count() >= 2 {
        Some(b'|')
    } else if b.contains(&b',') {
        Some(b',')
    } else if b.contains(&b';') {
        Some(b';')
    } else {
        None
    }
}

struct Cell<'a> {
    text: &'a str,
    start: usize,
    end: usize,
}

fn cells_of(line: &str, delimiter: u8) -> Vec<Cell<'_>> {
    let mut cells = Vec::new();
    let mut from = 0;
    let b = line.as_bytes();
    for i in 0..=b.len() {
        if i == b.len() || b[i] == delimiter {
            let raw = &line[from..i];
            let lead = raw.len() - utf16::trim_start(raw).len();
            let text = utf16::trim(raw);
            cells.push(Cell {
                text,
                start: from + lead,
                end: from + lead + text.len(),
            });
            from = i + 1;
        }
    }
    if delimiter == b'|' {
        if cells.first().is_some_and(|c| c.text.is_empty()) {
            cells.remove(0);
        }
        if cells.last().is_some_and(|c| c.text.is_empty()) {
            cells.pop();
        }
    }
    cells
}

/// Every match of one shape in a window, as `String.prototype.matchAll` with the lookahead checked by hand.
fn matches_in(shape: &Shape, window: &str, mut each: impl FnMut(usize, usize)) {
    let mut pos = 0;
    while pos <= window.len() {
        let Some(caps) = shape.re().captures_at(window, pos) else { break };
        let whole = caps.get(0).expect("group 0");
        let refused = match shape.ahead {
            Ahead::None => false,
            Ahead::NotBase64Char => window[whole.end()..]
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphanumeric() || c == '/' || c == '+'),
            Ahead::NotAnt => window[whole.start()..].get(3..).is_some_and(|rest| rest.starts_with("ant-")),
        };
        if refused {
            // No match starts here: look again from the next character, as a backtracking engine would.
            pos = whole.start() + window[whole.start()..].chars().next().map_or(1, char::len_utf8);
            continue;
        }
        if let Some(value) = caps.get(shape.group) {
            if accepts(shape.accept, value.as_str()) {
                each(value.start(), value.end());
            }
        }
        pos = if whole.end() > whole.start() {
            whole.end()
        } else {
            whole.end() + 1
        };
    }
}

/// Which shapes each line could match, from one pass of every shape's needles over the whole text: a bit per
/// shape. A needle is ASCII and matched without regard to ASCII case, which every pattern's case allows (the
/// `i` patterns fold more, but JavaScript without the `u` flag folds no non-ASCII letter into an ASCII one).
fn candidates(text: &str, lines: &[(usize, usize)]) -> Vec<u32> {
    static FINDER: OnceLock<(aho_corasick::AhoCorasick, Vec<u32>)> = OnceLock::new();
    let (finder, masks) = FINDER.get_or_init(|| {
        let mut needles = Vec::new();
        let mut masks = Vec::new();
        for (i, shape) in shapes().iter().enumerate() {
            for n in shape.needles {
                needles.push(*n);
                masks.push(1u32 << i);
            }
        }
        let finder = aho_corasick::AhoCorasick::builder()
            .ascii_case_insensitive(true)
            .build(&needles)
            .expect("needles");
        (finder, masks)
    });
    let mut out = vec![0u32; lines.len()];
    let mut line = 0;
    for m in finder.find_overlapping_iter(text) {
        while lines[line].1 < m.start() {
            line += 1;
        }
        out[line] |= masks[m.pattern().as_usize()];
    }
    out
}

fn scan(text: &str) -> Vec<Found> {
    let mut found = Vec::new();
    let mut lines: Vec<(usize, usize)> = Vec::new();
    let b = text.as_bytes();
    let mut line_start = 0;
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'\r' => {
                lines.push((line_start, i));
                i += if b.get(i + 1) == Some(&b'\n') { 2 } else { 1 };
                line_start = i;
            }
            b'\n' => {
                lines.push((line_start, i));
                i += 1;
                line_start = i;
            }
            _ => i += 1,
        }
    }
    lines.push((line_start, text.len()));

    let could = candidates(text, &lines);
    let mut table: Option<(u8, Vec<Column>)> = None;
    for (index, &(start, end)) in lines.iter().enumerate() {
        let could = could[index];
        let index = index + 1;
        let line = &text[start..end];
        let units = utf16::len(line);
        let mut from = 0;
        while from < units.max(1) {
            let lo = utf16::byte_at(line, from);
            let hi = utf16::byte_at(line, from + WINDOW);
            let window = &line[lo..hi];
            for (i, shape) in shapes().iter().enumerate() {
                if could & (1 << i) == 0 {
                    continue;
                }
                matches_in(shape, window, |s, e| {
                    found.push(Found {
                        kind: shape.kind,
                        line: index,
                        start: start + lo + s,
                        end: start + lo + e,
                    })
                });
            }
            if from + WINDOW >= units {
                break;
            }
            from += WINDOW - OVERLAP;
        }

        let delimiter = delimiter_of(line);
        if let Some((d, columns)) = &table {
            if delimiter == Some(*d) {
                let cells = cells_of(line, *d);
                if !cells.iter().all(|c| rx().separator_row.is_match(c.text) || c.text.is_empty()) {
                    for column in columns {
                        if let Some(cell) = cells.get(column.at) {
                            if plausible_cell(cell.text, *column) {
                                found.push(Found {
                                    kind: "password-column",
                                    line: index,
                                    start: start + cell.start,
                                    end: start + cell.end,
                                });
                            }
                        }
                    }
                }
                continue;
            }
        }
        table = None;
        if let Some(d) = delimiter {
            if units <= WINDOW {
                let columns: Vec<Column> = cells_of(line, d)
                    .iter()
                    .enumerate()
                    .filter(|(_, c)| rx().secret_header.is_match(c.text))
                    .map(|(at, c)| Column {
                        at,
                        short: rx().short_header.is_match(c.text),
                        worded: c.text.chars().any(utf16::is_space),
                    })
                    .collect();
                if !columns.is_empty() {
                    table = Some((d, columns));
                }
            }
        }
    }
    found
}

fn hits_of(found: &[Found]) -> Vec<Hit> {
    let mut sorted: Vec<&Found> = found.iter().collect();
    sorted.sort_by_key(|f| f.line);
    let mut seen = std::collections::HashSet::new();
    let mut hits = Vec::new();
    for f in sorted {
        if seen.insert((f.kind, f.line)) {
            hits.push(Hit {
                kind: f.kind,
                line: f.line,
            });
        }
    }
    hits
}

#[cfg(test)]
pub fn find_credentials(text: &str) -> Vec<Hit> {
    hits_of(&scan(text))
}

/// Where each blank line and each END fence is in a text: what ends a private key's body.
type Ends = (Vec<usize>, Vec<(usize, usize)>);

/// `text` with every value found replaced by `REDACTED`, and what was found; see `redactCredentials`.
pub fn redact(text: &str) -> (String, Vec<Hit>) {
    let found = scan(text);
    if found.is_empty() {
        return (text.to_string(), Vec::new());
    }
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    // Every blank line and END fence, found once: searching from each key to the end of the text is quadratic in
    // a text of many keys.
    let mut ends: Option<Ends> = None;
    for f in &found {
        if f.kind != "private-key" {
            ranges.push((f.start, f.end));
            continue;
        }
        let Some(body_start) = text[f.end..].find('\n').map(|i| f.end + i) else {
            continue;
        };
        let (blanks, fences) = ends.get_or_insert_with(|| {
            // Overlapping, as `indexOf` from any offset finds them: "\n\n\n" holds two.
            let blanks = text
                .as_bytes()
                .windows(2)
                .enumerate()
                .filter(|(_, w)| w == b"\n\n")
                .map(|(i, _)| i)
                .collect();
            let fences = rx().end_fence.find_iter(text).map(|m| (m.start(), m.end())).collect();
            (blanks, fences)
        });
        let next = fences.partition_point(|(_, e)| *e <= body_start);
        let close = match fences.get(next) {
            // A fence the key's own line runs into is found again from the key's body, as `exec` from there would.
            Some(&(s, _)) if s < body_start => rx().end_fence.find_at(text, body_start).map(|m| m.start()),
            Some(&(s, _)) => Some(s),
            None => None,
        };
        let blank = blanks.get(blanks.partition_point(|b| *b < body_start + 1)).copied();
        let stop = match close {
            Some(c) if blank.is_none_or(|b| c < b) => text[..c].char_indices().next_back().map_or(0, |(i, _)| i),
            _ => blank.unwrap_or(text.len()),
        };
        if stop > body_start + 1 {
            ranges.push((body_start + 1, stop));
        }
    }
    ranges.sort_by_key(|r| r.0);
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for (start, end) in ranges {
        if end <= at {
            continue;
        }
        out.push_str(&text[at..start.max(at)]);
        out.push_str(REDACTED);
        at = end;
    }
    out.push_str(&text[at..]);
    (out, hits_of(&found))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(text: &str) -> Vec<&'static str> {
        find_credentials(text).iter().map(|h| h.kind).collect()
    }

    #[test]
    fn finds_what_the_node_scanner_finds() {
        assert_eq!(
            redact("Access\npassword: Tr0ub4dor&3xq\n"),
            (
                "Access\npassword: [credential removed]\n".into(),
                vec![Hit {
                    kind: "password-assignment",
                    line: 2
                }]
            )
        );
        assert_eq!(kinds("notes\nghp_0123456789abcdefABCDEFGHIJKLMNOPQRSTUV\n"), vec!["github-token"]);
        assert_eq!(kinds("sk-ant-0123456789abcdefABCDEF0123"), vec!["anthropic-key"]);
        assert_eq!(kinds("password: changeme"), Vec::<&str>::new());
        assert_eq!(kinds("user,password\nalice,0123456789abcdef"), vec!["password-column"]);
        assert_eq!(
            kinds("aws_secret_access_key = 0123456789abcdefABCDEF0123456789abcdef/+"),
            vec!["aws-secret-key", "secret-assignment"]
        );
        // The lookahead refuses a 41st key character.
        assert_eq!(
            kinds("secret_access_key=0123456789abcdefABCDEF0123456789abcdef/+x"),
            vec!["secret-assignment"]
        );
    }

    #[test]
    fn ends_a_private_key_without_a_fence_at_its_blank_line() {
        let (out, _) = redact("-----BEGIN PRIVATE KEY-----\n0123456789abcdef\n\n\nafter");
        assert_eq!(out, "-----BEGIN PRIVATE KEY-----\n[credential removed]\n\n\nafter");
    }

    #[test]
    fn redacts_a_private_key_body_and_keeps_its_fences() {
        let (out, hits) = redact("-----BEGIN RSA PRIVATE KEY-----\n0123456789abcdef\n-----END RSA PRIVATE KEY-----\n");
        assert_eq!(
            out,
            "-----BEGIN RSA PRIVATE KEY-----\n[credential removed]\n-----END RSA PRIVATE KEY-----\n"
        );
        assert_eq!(
            hits,
            vec![Hit {
                kind: "private-key",
                line: 1
            }]
        );
    }
}
