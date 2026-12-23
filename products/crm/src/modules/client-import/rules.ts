/**
 * Pure, and nothing here opens a file: a credential file or a client's source code is decided from its
 * name and its folder's names, so its contents are never read, printed or sent anywhere.
 */

/** `rule` is a stable id the plan uses; `reason` is for a person. */
export interface Verdict {
  action: "import" | "skip" | "refuse";
  rule: string;
  reason: string;
}

export const extOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

export const stemOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
};

/** Version control history can hold every secret ever committed. */
const VCS_DIRS = new Set([".git", ".svn", ".hg", ".bzr", "cvs", "_darcs"]);

const BUILD_DIRS = new Set([
  "node_modules", "bower_components", "jspm_packages", ".pnpm-store",
  "dist", "build", "out", ".next", ".nuxt", ".svelte-kit", ".turbo", ".vite", ".angular", ".expo",
  ".cache", ".parcel-cache", "coverage", ".nyc_output",
  "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", ".venv", "venv",
  ".gradle", ".terraform", ".serverless", ".aws-sam", ".dart_tool", "pods", "deriveddata",
]);

/**
 * Throwaway working folders. One that holds a code project is refused whole (a scratch copy of a client's
 * repository is still their source code); any other is skipped.
 */
export const WORKING_DIRS = new Set(["scratch", "sandbox", "playground", "tmp", "temp"]);

/** One of these is enough: the folder is refused whole and never read. */
const PROJECT_MANIFESTS = new Set([
  "package.json", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "pnpm-workspace.yaml", "bun.lockb", "bun.lock",
  "deno.json", "deno.jsonc", "tsconfig.json", "jsconfig.json",
  "pyproject.toml", "setup.py", "setup.cfg", "pipfile", "pipfile.lock", "poetry.lock", "requirements.txt", "pyvenv.cfg",
  "cargo.toml", "cargo.lock", "go.mod", "go.sum", "pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts",
  "composer.json", "composer.lock", "gemfile", "gemfile.lock", "mix.exs", "package.swift", "podfile", "pubspec.yaml", "cmakelists.txt",
  "dockerfile", "docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml", ".replit", "replit.nix", "angular.json",
  "next.config.js", "next.config.mjs", "next.config.ts", "vite.config.js", "vite.config.ts", "nuxt.config.ts", "svelte.config.js",
]);
const PROJECT_MANIFEST_EXTS = new Set(["csproj", "fsproj", "vbproj", "sln", "xcodeproj", "xcworkspace"]);

/** A project marker only beside code: a folder of documents may be a repository too. */
const REPO_MARKERS = new Set([".git", ".gitignore", ".gitattributes", ".hgignore"]);

/** Null when the name says nothing. */
export function folderVerdict(name: string): Verdict | null {
  const lower = name.toLowerCase();
  if (VCS_DIRS.has(lower)) return { action: "skip", rule: "vcs", reason: "version control history, not client material" };
  if (BUILD_DIRS.has(lower)) return { action: "skip", rule: "build-output", reason: "build output, dependencies or a cache" };
  if (lower.startsWith(".")) return { action: "skip", rule: "hidden", reason: "a hidden folder (a tool's or an editor's own state)" };
  return null;
}

export function projectManifestIn(entryNames: readonly string[]): string | null {
  for (const name of entryNames) {
    const lower = name.toLowerCase();
    if (PROJECT_MANIFESTS.has(lower) || PROJECT_MANIFEST_EXTS.has(extOf(lower))) return name;
  }
  return null;
}

export function repoMarkerIn(entryNames: readonly string[]): string | null {
  return entryNames.find((n) => REPO_MARKERS.has(n.toLowerCase())) ?? null;
}

const CODE_EXTS = new Set([
  "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "vue", "svelte", "astro",
  "py", "pyw", "ipynb", "rb", "php", "java", "kt", "kts", "scala", "groovy", "gradle", "go", "rs",
  "c", "h", "cc", "cpp", "cxx", "hpp", "hh", "cs", "fs", "vb", "swift", "m", "mm", "dart", "lua", "pl", "pm",
  "jl", "ex", "exs", "erl", "hrl", "clj", "cljs", "elm", "hs", "ml", "r",
  "sh", "bash", "zsh", "fish", "ps1", "psm1", "bat", "cmd",
  "css", "scss", "sass", "less", "styl",
  "tf", "tfvars", "hcl", "proto", "graphql", "gql", "prisma",
  "toml", "ini", "cfg", "conf", "properties", "env",
  "patch", "diff",
]);

/** Raw data, which can hold a client's customers' personal data. */
const RAW_DATA_EXTS = new Set([
  "sql", "dump", "db", "sqlite", "sqlite3", "db3", "mdb", "accdb", "bak", "parquet", "avro", "orc", "feather",
  "jsonl", "ndjson", "har", "pcap", "pcapng",
]);

const VIDEO_EXTS = new Set(["mp4", "mov", "avi", "mkv", "webm", "m4v", "wmv", "flv", "mpg", "mpeg", "3gp", "mts2"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "m4a", "aac", "ogg", "oga", "flac", "opus", "wma", "aiff"]);
const ARCHIVE_EXTS = new Set(["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "zst", "lz", "cab"]);
const PROGRAM_EXTS = new Set(["exe", "dmg", "pkg", "msi", "iso", "app", "bin", "so", "dll", "dylib", "class", "jar", "war", "wasm", "o", "a", "apk", "ipa", "deb", "rpm"]);
const FONT_EXTS = new Set(["ttf", "otf", "woff", "woff2", "eot"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "heif", "tif", "tiff", "bmp", "avif"]);
/** Skipped unless a person asks for one. */
const MACHINE_DATA_EXTS = new Set(["json", "yaml", "yml", "xml", "plist", "lock", "map"]);
const LOG_EXTS = new Set(["log", "err", "out", "trace"]);
const DOCUMENT_EXTS = new Set([
  "pdf", "doc", "docx", "odt", "rtf", "md", "markdown", "txt", "text", "pages",
  "ppt", "pptx", "key", "odp", "xls", "xlsx", "ods", "numbers", "csv", "tsv", "html", "htm", "eml", "msg",
]);

/** `key` is also Keynote's extension: a deck is refused with the keys rather than guessed at. */
const KEY_EXTS = new Set(["pem", "key", "p12", "pfx", "jks", "keystore", "kdbx", "kdb", "ppk", "ovpn", "gpg", "pgp", "asc", "crt", "cer", "der", "p8", "tfstate"]);

/** By their whole name. */
const CREDENTIAL_NAMES = new Set([
  ".npmrc", ".yarnrc", ".yarnrc.yml", ".pypirc", ".netrc", "_netrc", ".pgpass", ".htpasswd", ".git-credentials", ".dockercfg",
  ".boto", ".s3cfg", "credentials", "credentials.json", "credentials.csv", "token.json", "auth.json",
  "kubeconfig", ".kube", "wp-config.php", "terraform.tfvars", "service-account.json", "serviceaccount.json",
]);

/**
 * Whole words, and the plural ("passwords.xlsx"). Not the singular, and not "token" or "login": a password
 * reset notice and design tokens are ordinary client material.
 */
const CREDENTIAL_WORDS = /\b(passwords|passwd|credentials|secrets|api ?keys|access ?keys|private ?keys)\b/;
/** A template holds the names of secrets, not their values: refused as code rather than as a credential. */
const ENV_TEMPLATE = /^\.env\.(example|sample|template|dist|defaults)$|\.env\.(example|sample|template)$/;
const CREDENTIAL_NAME_SHAPES = [
  /^\.env(\..*)?$/, // .env, .env.local, .env.production
  /\.env$/, // prod.env
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /^client_secret.*\.json$/,
  /service[-_]?account.*\.json$/,
];

const PERSONAL_WORDS =
  /\b(passport|id (card|document)|identity (card|document)|national id|drivers? licen[cs]e|driving licen[cs]e|birth certificate|marriage certificate|payslips?|pay slips?|salary slips?|bank statements?|tax returns?|medical (report|record|certificate)|sick note)\b/;

function nameWords(name: string): string {
  return ` ${stemOf(name).toLowerCase().replace(/[_\-.()[\]{}+,]+/g, " ").replace(/\s+/g, " ").trim()} `;
}

const CHECKSUM = /\.(sha1|sha256|sha512|md5)$|^(sha1|sha256|sha512|md5)sums?(\.txt)?$|^checksums?(\.txt)?$|[-_.]sha(1|256|512)\.txt$/;

function isSystemFile(lower: string): boolean {
  return (
    lower === ".ds_store" || lower === "thumbs.db" || lower === "desktop.ini" || lower === "icon\r" ||
    lower.startsWith("~$") || lower.startsWith(".~lock") || lower.startsWith("._") ||
    /\.(swp|swo|tmp|temp|part|crdownload|download|pyc|pyo|tsbuildinfo)$/.test(lower) || lower.endsWith("~")
  );
}

/**
 * Null when the file has to be read first. Order matters: a credential is refused before anything else is
 * said about it, so `.env` is a credential and not merely a hidden file.
 */
export function fileNameVerdict(name: string): Verdict | null {
  const lower = name.toLowerCase();
  const ext = extOf(lower);
  const words = nameWords(lower);

  if (ENV_TEMPLATE.test(lower)) {
    return { action: "refuse", rule: "source-code", reason: "an environment template (the names of a program's settings): configuration, never in the record" };
  }
  if (CREDENTIAL_NAMES.has(lower) || CREDENTIAL_NAME_SHAPES.some((re) => re.test(lower)) || KEY_EXTS.has(ext)) {
    return { action: "refuse", rule: "credential-name", reason: "a credential file by its name (keys, tokens, .env and the like): never stored, and never opened by the importer" };
  }
  // password.ts is code about passwords, refused below as code; passwords.xlsx holds them.
  if (CREDENTIAL_WORDS.test(words) && !IMAGE_EXTS.has(ext) && !CODE_EXTS.has(ext)) {
    return { action: "refuse", rule: "credential-name", reason: "its name says it holds passwords, keys or tokens: never stored, and never opened by the importer" };
  }
  if (isSystemFile(lower)) return { action: "skip", rule: "system-file", reason: "a system or editor scratch file" };
  if (lower.startsWith(".")) return { action: "skip", rule: "hidden", reason: "a hidden file (a tool's own state)" };
  if (PERSONAL_WORDS.test(words)) return { action: "refuse", rule: "personal", reason: "looks like a personal document (its name), not client material" };
  if (CODE_EXTS.has(ext)) return { action: "refuse", rule: "source-code", reason: `source code (.${ext}): code stays in git, never in the record` };
  if (RAW_DATA_EXTS.has(ext)) return { action: "refuse", rule: "raw-data", reason: `a raw data file (.${ext}): a dump can hold a client's customers' personal data` };
  if (VIDEO_EXTS.has(ext)) return { action: "skip", rule: "video", reason: "a video: recordings stay where they were made" };
  if (AUDIO_EXTS.has(ext)) return { action: "skip", rule: "audio", reason: "an audio recording: recordings stay in the meeting recorder" };
  if (ARCHIVE_EXTS.has(ext)) return { action: "skip", rule: "archive", reason: "an archive: unpack it and point the importer at what is inside, so each file is checked" };
  if (PROGRAM_EXTS.has(ext)) return { action: "skip", rule: "program", reason: "a program or a compiled file" };
  if (FONT_EXTS.has(ext)) return { action: "skip", rule: "font", reason: "a font file" };
  if (LOG_EXTS.has(ext)) return { action: "skip", rule: "log", reason: "a log: a program's output, not a document" };
  if (CHECKSUM.test(lower)) return { action: "skip", rule: "checksums", reason: "checksums of other files, not a document" };
  // "screen.png.txt": text a tool read out of another file, which is not new material.
  const inner = extOf(stemOf(lower));
  if ((ext === "txt" || ext === "md" || ext === "json") && (IMAGE_EXTS.has(inner) || DOCUMENT_EXTS.has(inner))) {
    return { action: "skip", rule: "derived-text", reason: `text a tool read out of a .${inner} file (OCR or extraction): import the file itself` };
  }
  return null;
}

export const isCodeFile = (name: string) => CODE_EXTS.has(extOf(name));
export const isImageFile = (name: string) => IMAGE_EXTS.has(extOf(name));
export const isDocumentFile = (name: string) => DOCUMENT_EXTS.has(extOf(name));
export const isMachineData = (name: string) => MACHINE_DATA_EXTS.has(extOf(name));
export const isCredentialName = (name: string) => fileNameVerdict(name)?.rule === "credential-name";

/**
 * Versions, stages, export forms, copies and a trailing date. A leading date is a name's own
 * ("2026-09-16-call-prep") and is kept.
 */
const VARIANT_SUFFIX = /(?:[\s_-]+(?:v\d+(?:\.\d+)*|final|draft|full|flattened|locked|iccbak|copy|\d{4}-\d{2}-\d{2}|20\d{6})|\s*\(\d+\))$/i;

/**
 * `deck-v2-final.pdf` and `deck (1).pdf` are both `deck.pdf`. Files in one folder with the same key are
 * versions of one document. Different extensions are different files, never versions.
 */
export function variantKey(name: string): string {
  let stem = stemOf(name);
  for (let next = stem.replace(VARIANT_SUFFIX, ""); next !== stem && next.trim(); next = stem.replace(VARIANT_SUFFIX, "")) stem = next;
  return `${stem.trim().toLowerCase()}.${extOf(name)}`;
}
