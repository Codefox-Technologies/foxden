//! `foxden-doc-reader`: the document reader of `@codefox/shared/files/read-document`, as a static binary.
//!
//! One job in, one answer out: the job is a JSON object on stdin (`ReadJob`, with `bytes` in base64 and the
//! type the caller sniffed from them as `mime`), and the answer is one JSON object
//! (`ReadResult` or `ReadFailure`). It runs under a hard address-space ceiling (`--max-memory-mb`) and a CPU-time
//! ceiling (`--max-cpu-seconds`) set on itself before it reads a byte; the caller keeps its own deadline. It
//! reads no environment, opens no file and makes no connection: everything it sees comes in on stdin.

mod credentials;
mod docx;
mod jsre;
mod office;
mod pdf;
mod utf16;
mod zip;

use std::io::{Read, Write};

use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};

const PDF_MIME: &str = "application/pdf";
const DOCX_MIME: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX_MIME: &str = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const XLSX_MIME: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    bytes: Option<String>,
    text: Option<String>,
    mime: Option<String>,
    max_input_bytes: u64,
    max_chars: usize,
    keep_file_text: bool,
    pdf_pages: Option<PdfPages>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PdfPages {
    max_pages: usize,
}

/// Postgres text cannot hold NUL, and a PDF's text layer sometimes carries one.
fn without_nul(s: &str) -> String {
    s.replace('\0', "")
}

/// The worker's `part`: cut, NULs out, redacted.
fn part(text: &str, max_chars: usize, keep: bool, mime: Option<&str>, kind: &str) -> Value {
    let truncated = utf16::len(text) > max_chars;
    let kept = without_nul(if truncated { utf16::prefix(text, max_chars) } else { text });
    let (redacted, hits) = credentials::redact(&kept);
    json!({ "kind": kind, "mime": mime, "text": if keep { redacted } else { String::new() }, "truncated": truncated, "hits": hits })
}

fn unreadable(detail: impl Into<String>) -> Value {
    let detail: String = detail.into();
    json!({ "error": "unreadable", "reason": "parse", "detail": utf16::prefix(&detail, 200) })
}

fn too_large() -> Value {
    json!({ "error": "document_too_large" })
}

/// `extractFileText`'s answer for bytes of the sniffed type: `(kind, text)` or the failure.
fn file_text(bytes: &[u8], mime: Option<&str>, cap: usize) -> Result<(&'static str, String), Value> {
    match mime {
        Some(PPTX_MIME) | Some(XLSX_MIME) => {
            let pptx = mime == Some(PPTX_MIME);
            match office::office_text(bytes, pptx, cap) {
                Ok((text, _)) => Ok((if pptx { "pptx" } else { "xlsx" }, text)),
                Err(office::OfficeError::TooLarge) => Err(too_large()),
                Err(office::OfficeError::Unreadable(why)) => Err(unreadable(why)),
            }
        }
        Some(PDF_MIME) => pdf::text(bytes, cap).map(|t| ("pdf", t)).map_err(unreadable),
        Some(DOCX_MIME) => match office::docx_inflation(bytes, office::DOCX_XML_BUDGET) {
            office::Inflation::TooLarge => Err(too_large()),
            office::Inflation::Unreadable => Err(unreadable("not a DOCX this can measure")),
            office::Inflation::Within => docx::docx_text(bytes, cap).map(|(t, _)| ("docx", t)).map_err(unreadable),
        },
        _ => Ok(("text", String::from_utf8_lossy(bytes).into_owned())),
    }
}

fn run(job: Job) -> Value {
    let bytes = match job.bytes.as_deref().map(|b| base64::engine::general_purpose::STANDARD.decode(b)) {
        None => None,
        Some(Ok(b)) => Some(b),
        Some(Err(_)) => return unreadable("bytes are not base64"),
    };
    let mut result = serde_json::Map::new();
    if let Some(bytes) = &bytes {
        if bytes.len() as u64 > job.max_input_bytes {
            return too_large();
        }
        if let Some(pages) = &job.pdf_pages {
            let pdf = match pdf::pages(bytes, pages.max_pages, job.max_chars) {
                Ok(pages) => json!({ "pages": pages.into_iter().enumerate().map(|(i, text)| {
                    let (text, hits) = credentials::redact(&without_nul(&text));
                    json!({ "page": i + 1, "text": text, "hits": hits })
                }).collect::<Vec<_>>() }),
                Err(code) => json!({ "error": code }),
            };
            result.insert("pdf".into(), pdf);
        } else {
            // The cap is applied by the extractor, one past the kept length, so a long text is never held twice.
            match file_text(bytes, job.mime.as_deref(), job.max_chars + 1) {
                Ok((kind, text)) => {
                    result.insert(
                        "file".into(),
                        part(&text, job.max_chars, job.keep_file_text, job.mime.as_deref(), kind),
                    );
                }
                Err(failure) => return failure,
            }
        }
    }
    if let Some(text) = &job.text {
        result.insert("given".into(), part(text, job.max_chars, true, None, "text"));
    }
    Value::Object(result)
}

macro_rules! limit {
    ($resource:expr, $value:expr) => {{
        let value: u64 = $value;
        let lim = libc::rlimit {
            rlim_cur: value as libc::rlim_t,
            rlim_max: value as libc::rlim_t,
        };
        // SAFETY: setrlimit reads one plain struct; a refusal leaves the limit as it was, and the caller's deadline stands.
        unsafe {
            libc::setrlimit($resource, &lim);
        }
    }};
}

fn arg(args: &[String], name: &str) -> Option<u64> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .and_then(|v| v.parse().ok())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if let Some(mb) = arg(&args, "--max-memory-mb") {
        limit!(libc::RLIMIT_AS, mb.max(32) * 1024 * 1024);
    }
    if let Some(s) = arg(&args, "--max-cpu-seconds") {
        limit!(libc::RLIMIT_CPU, s.max(1));
    }
    // A parser that panics on a hostile file is answered as unreadable, without its message on stderr.
    std::panic::set_hook(Box::new(|_| {}));
    let mut input = Vec::new();
    let answer = match std::io::stdin().read_to_end(&mut input) {
        Err(e) => unreadable(e.to_string()),
        Ok(_) => match serde_json::from_slice::<Job>(&input) {
            Err(e) => unreadable(format!("job: {e}")),
            Ok(job) => {
                drop(input);
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run(job))).unwrap_or_else(|p| {
                    let why = p
                        .downcast_ref::<&str>()
                        .map(|s| s.to_string())
                        .or_else(|| p.downcast_ref::<String>().cloned())
                        .unwrap_or_default();
                    unreadable(format!("panic: {why}"))
                })
            }
        },
    };
    let mut out = std::io::stdout().lock();
    let _ = serde_json::to_writer(&mut out, &answer);
    let _ = out.flush();
}
