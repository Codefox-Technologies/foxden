import postcss, { type AtRule, type ChildNode, type Node } from "postcss";

type CssStripReason =
  | "import"
  | "namespace"
  | "font_face_offsite"
  | "url_offsite"
  | "url_data"
  | "expression"
  | "moz_binding"
  | "behavior"
  | "progid"
  | "parse_failed";

export type CssSanitizeResult = {
  css: string;
  stripped: Array<{ at: string; reason: CssStripReason }>;
};

function at(node: ChildNode): string {
  const start = node.source?.start;
  return start ? `${start.line}:${start.column}` : "input";
}

function decodeCssEscapes(value: string): string {
  return value.replace(/\\([0-9a-f]{1,6})(?:[\t\n\f\r ]|\r\n)?|\\([^\n\r\f0-9a-f])/gi, (_match, hex: string | undefined, char: string | undefined) => {
    if (hex !== undefined) {
      const codePoint = Number.parseInt(hex, 16);
      return codePoint === 0 || codePoint > 0x10ffff ? "\uFFFD" : String.fromCodePoint(codePoint);
    }
    return char ?? "";
  });
}

function normaliseCssToken(value: string): string {
  return decodeCssEscapes(value.replace(/\/\*[\s\S]*?\*\//g, "")).toLowerCase();
}

function urlValues(value: string): string[] {
  const values: string[] = [];
  const normalised = decodeCssEscapes(value.replace(/\/\*[\s\S]*?\*\//g, ""));
  const start = /\burl\s*\(/gi;
  let match: RegExpExecArray | null;

  while ((match = start.exec(normalised)) !== null) {
    let index = start.lastIndex;
    while (/\s/.test(normalised[index] ?? "")) index += 1;
    const quote = normalised[index] === '"' || normalised[index] === "'" ? normalised[index++] : undefined;
    const valueStart = index;
    let escaped = false;

    for (; index < normalised.length; index += 1) {
      const char = normalised[index];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (quote ? char === quote : char === ")") break;
    }

    if (index >= normalised.length) {
      values.push("");
      break;
    }

    const candidate = normalised.slice(valueStart, index).trim();
    if (quote) {
      index += 1;
      while (/\s/.test(normalised[index] ?? "")) index += 1;
      if (normalised[index] !== ")") {
        values.push("");
        break;
      }
    }
    values.push(candidate);
    start.lastIndex = index + 1;
  }

  return values;
}

function allowedOriginSet(allowedOrigins: string[]): Set<string> {
  const origins = new Set<string>();
  for (const allowed of allowedOrigins) {
    try {
      origins.add(new URL(allowed).origin);
    } catch {
      // Invalid allowlist entries grant no access.
    }
  }
  return origins;
}

function unsafeUrl(value: string, allowedOrigins: Set<string>): "url_data" | "url_offsite" | undefined {
  const candidate = value.trim();
  if (/^data:/i.test(candidate)) return "url_data";

  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(candidate);
  const isNetworkPath = /^(?:\/\/|\\\\)/.test(candidate);
  if (!hasScheme && !isNetworkPath) return undefined;

  try {
    const parsed = new URL(candidate.replace(/^\\\\/, "//"), "https://relative.invalid");
    return allowedOrigins.has(parsed.origin) ? undefined : "url_offsite";
  } catch {
    return "url_offsite";
  }
}

function unsafeUrlsIn(value: string, allowedOrigins: Set<string>): Array<"url_data" | "url_offsite"> {
  return urlValues(value)
    .map((url) => unsafeUrl(url, allowedOrigins))
    .filter((reason): reason is "url_data" | "url_offsite" => reason !== undefined);
}

function unsafeUrlIn(value: string, allowedOrigins: Set<string>): "url_data" | "url_offsite" | undefined {
  return unsafeUrlsIn(value, allowedOrigins)[0];
}

function splitSelectors(selectorList: string): string[] {
  const selectors: string[] = [];
  let start = 0;
  let quote: "'" | '"' | undefined;
  let escaped = false;
  let comment = false;
  let roundDepth = 0;
  let squareDepth = 0;

  for (let index = 0; index < selectorList.length; index += 1) {
    const char = selectorList[index];
    const next = selectorList[index + 1];
    if (comment) {
      if (char === "*" && next === "/") {
        comment = false;
        index += 1;
      }
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === "/" && next === "*") {
      comment = true;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "(") roundDepth += 1;
    else if (char === ")") roundDepth = Math.max(0, roundDepth - 1);
    else if (char === "[") squareDepth += 1;
    else if (char === "]") squareDepth = Math.max(0, squareDepth - 1);
    else if (char === "," && roundDepth === 0 && squareDepth === 0) {
      selectors.push(selectorList.slice(start, index).trim());
      start = index + 1;
    }
  }
  selectors.push(selectorList.slice(start).trim());
  return selectors;
}

function startsWithScope(selector: string): boolean {
  if (!selector.startsWith(".pf-form")) return false;
  const next = selector[".pf-form".length];
  return next === undefined || /[\s>+~.#:[\]]/.test(next);
}

function hasRuleOrKeyframesAncestor(node: ChildNode): boolean {
  let parent: Node | undefined = node.parent;
  while (parent && parent.type !== "root" && parent.type !== "document") {
    if (parent.type === "rule") return true;
    if (parent.type === "atrule" && /(?:^|-)keyframes$/i.test(normaliseCssToken((parent as AtRule).name))) return true;
    parent = parent.parent;
  }
  return false;
}

function parseFailureReason(input: string): CssStripReason {
  const normalised = normaliseCssToken(input);
  if (/\@\s*import\b/.test(normalised)) return "import";
  if (/\@\s*namespace\b/.test(normalised)) return "namespace";
  if (/\@\s*font-face\b/.test(normalised)) return "font_face_offsite";
  if (/\bprogid\s*:/.test(normalised)) return "progid";
  if (/\bbehavior\s*:/.test(normalised)) return "behavior";
  if (/-moz-binding\s*:/.test(normalised)) return "moz_binding";
  if (/\burl\s*\(\s*data:/i.test(normalised)) return "url_data";
  return "parse_failed";
}

export function sanitizeCss(input: string, allowedOrigins: string[]): CssSanitizeResult {
  const stripped: CssSanitizeResult["stripped"] = [];
  let root;
  try {
    root = postcss.parse(input);
  } catch {
    return { css: "", stripped: [{ at: "input", reason: parseFailureReason(input) }] };
  }

  const origins = allowedOriginSet(allowedOrigins);

  root.walkAtRules((rule) => {
    const name = normaliseCssToken(rule.name);
    if (name === "import" || name === "namespace") {
      stripped.push({ at: at(rule), reason: name });
      rule.remove();
      return;
    }
    if (name === "font-face") {
      let offsite = false;
      rule.walkDecls((declaration) => {
        if (normaliseCssToken(declaration.prop) === "src" && unsafeUrlsIn(declaration.value, origins).includes("url_offsite")) offsite = true;
      });
      if (offsite) {
        stripped.push({ at: at(rule), reason: "font_face_offsite" });
        rule.remove();
        return;
      }
    }
    const urlReason = unsafeUrlIn(rule.params, origins);
    if (urlReason) {
      stripped.push({ at: at(rule), reason: urlReason });
      rule.remove();
    }
  });

  root.walkDecls((declaration) => {
    const property = normaliseCssToken(declaration.prop);
    const value = normaliseCssToken(declaration.value);
    let reason: CssStripReason | undefined;
    if (property === "-moz-binding") reason = "moz_binding";
    else if (property === "behavior") reason = "behavior";
    else if (property === "filter" && /\bprogid\s*:/.test(value)) reason = "progid";
    else if (/\bexpression\s*\(/.test(value)) reason = "expression";
    else reason = unsafeUrlIn(declaration.value, origins);

    if (reason) {
      stripped.push({ at: at(declaration), reason });
      declaration.remove();
    }
  });

  root.walkRules((rule) => {
    if (hasRuleOrKeyframesAncestor(rule)) return;
    rule.selector = splitSelectors(rule.selector)
      .map((selector) => startsWithScope(selector) ? selector : `.pf-form ${selector}`)
      .join(", ");
  });

  return { css: root.toString(), stripped };
}
