/**
 * What a mirror follows, checked before it is kept: a repository git can fetch without a shell or a
 * prompt, a branch name, and path globs as git's `:(glob)` pathspec magic reads them (`*` and `?`
 * within one folder, `**` across folders). The same globs narrow `git log` and decide every path in
 * JavaScript (`pathMatcher`), so git and Library never disagree about which files are mirrored.
 */

/**
 * The forms a repository may take: https (never with a user or password in it: a token is the
 * mirror's sealed credential), ssh, scp-like `git@host:owner/name.git`, or a repository on this
 * server (`file://` or an absolute path). None starts with `-`, so none can be read as a git option.
 */
const REPOSITORY = [
  /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?\/[^\s@]+$/,
  /^ssh:\/\/(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9.-]+(?::\d{1,5})?\/\S+$/,
  /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s-]\S*$/,
  /^file:\/\/\/\S+$/,
  /^\/\S+$/,
];

export function repositoryError(repository: string): string | null {
  if (repository.length > 500) return "A repository's address is at most 500 characters.";
  return REPOSITORY.some((r) => r.test(repository))
    ? null
    : "Give the repository as https://host/owner/name.git, git@host:owner/name.git, ssh://host/path, or a path on this server. A token goes in the credential, never in the address.";
}

/** Whether the repository is fetched over SSH (its credential a deploy key) rather than HTTPS (a token). */
export const overSsh = (repository: string) => repository.startsWith("ssh://") || /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:/.test(repository);
/** A repository on this server: it takes no credential. */
export const isLocal = (repository: string) => repository.startsWith("/") || repository.startsWith("file://");

export function branchError(branch: string): string | null {
  return /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\.lock$)(?!.*\/$)[A-Za-z0-9._/-]{1,200}$/.test(branch) ? null : "Give the branch by name, such as main.";
}

export function globError(glob: string): string | null {
  const bad = (why: string) => `"${glob}": ${why}`;
  if (!glob || glob.length > 300) return bad("a path is 1 to 300 characters.");
  if (/[\u0000-\u001f\\[\]]/.test(glob)) return bad("brackets, backslashes and control characters are not path patterns here.");
  if (glob.startsWith("/") || glob.startsWith(":") || glob.startsWith("!")) return bad("give it relative to the repository's root, such as docs/**.");
  for (const seg of glob.split("/")) {
    if (seg === "" || seg === "." || seg === "..") return bad("no empty, . or .. folders.");
    if (seg.includes("**") && seg !== "**") return bad("** stands for whole folders: a/**/b, docs/**.");
  }
  return null;
}

/** A glob as a regular expression over a path from the repository's root, as git's `:(glob)` matches it. */
export function globToRegExp(glob: string): RegExp {
  const segs = glob.split("/");
  const body = segs
    .map((seg, i) => {
      const last = i === segs.length - 1;
      if (seg === "**") return last ? ".*" : "(?:[^/]*/)*";
      const re = seg.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
      return last ? re : `${re}/`;
    })
    .join("");
  return new RegExp(`^${body}$`);
}

export function pathMatcher(globs: string[]): (path: string) => boolean {
  const res = globs.map(globToRegExp);
  return (p) => res.some((r) => r.test(p));
}

/** The globs as git pathspecs. */
export const pathspecOf = (globs: string[]) => globs.map((g) => `:(glob)${g}`);
