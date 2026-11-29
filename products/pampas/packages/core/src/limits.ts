export const LIMITS = {
  serialisedBytes: 1_000_000,
  fields: 500,
  rules: 300,
  conditionDepth: 8,
  optionsPerField: 200,
  copyChars: 10_000,
  longTextChars: 50_000,
  regexChars: 256,
  defaultMaxLength: 10_000,
  customCssChars: 20_000,
  answerPayloadBytes: 2_000_000,
} as const;

/** Conservative linear-time linter: rejects nested quantifiers, quantified groups containing quantifiers or alternation, backreferences, lookbehind. */
export function regexIsSafe(pattern: string): boolean {
  if (pattern.length > LIMITS.regexChars) return false;
  if (/\\[1-9]/.test(pattern)) return false;               // backreferences
  if (/\(\?<[=!]/.test(pattern)) return false;              // lookbehind
  // a quantified group that itself contains a quantifier: (…+…)+ / (…*…)* / (…{n,}…){m}
  const quantifiedGroup = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*[+*{?]/;
  if (quantifiedGroup.test(pattern)) return false;
  // a quantified group whose body contains alternation: (…|…)+ / (…|…)* / (…|…)? / (…|…){m}
  const quantifiedAlternation = /\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)\s*[+*{?]/;
  if (quantifiedAlternation.test(pattern)) return false;
  if (/[+*}]\s*[+*]/.test(pattern.replace(/\\./g, ""))) return false; // a++ / a*+ / a{2}*
  if (nestedQuantifiedGroup(pattern)) return false;
  try { new RegExp(pattern, "u"); } catch { return false; }
  return true;
}

/** The two group rules above at every depth: a quantified group holding, inside any nested group, a quantifier or alternation: ((a+))+ / ((a|b))* */
function nestedQuantifiedGroup(pattern: string): boolean {
  const open: boolean[] = []; // one entry per open group: does its body hold + * { or |
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") { i++; continue; }
    if (inClass) { if (c === "]") inClass = false; continue; } // a character class is literal
    if (c === "[") { inClass = true; continue; }
    if (c === "(") { open.push(false); continue; }
    if (c === ")") {
      const risky = open.pop() ?? false;
      if (risky && /^\s*[+*{?]/.test(pattern.slice(i + 1))) return true;
      if (risky && open.length > 0) open[open.length - 1] = true;
      continue;
    }
    if ((c === "+" || c === "*" || c === "{" || c === "|") && open.length > 0) open[open.length - 1] = true;
  }
  return false;
}
