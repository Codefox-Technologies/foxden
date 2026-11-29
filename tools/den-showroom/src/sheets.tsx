import kitCss from "@brand/css/kit.css?inline";
import coreCss from "@brand/dist/core.css?inline";
import denCss from "@brand/css/den.css?inline";
import uiCss from "@brand/css/ui.css?inline";
import shellCss from "@brand/css/shell.css?inline";
import paletteCss from "@brand/css/palette.css?inline";

/**
 * The real stylesheets, in the order a den product imports them:
 * core, the product's accent, the chassis, the controls, the shell, then the
 * v9 opt-in files. Every `dist/product-*.css` writes `:root`, so only the worn
 * product's file is mounted; the v9 files arrive through globs, so a file not
 * landed yet is simply absent rather than a build error. The kit is always
 * styled through chassis roles. The v9 files are always mounted; only `data-den="v9"` on <html> switches them on, exactly
 * as in a product, so "v9 off" also proves the opt-in scope.
 *
 * The forced-state copy is the lab's trick (as devtools force a state): each
 * rule-bearing sheet again, with `:hover`, `:focus-visible`, `:focus-within`
 * and `:active` re-keyed to `[data-force~=...]`, so a specimen can be drawn
 * hovered, focused or pressed without a pointer. It matches only elements
 * that carry `data-force`, so it changes nothing else.
 */

const inline = (files: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(files).map(([path, css]) => [path.split("/").pop()!.replace(/\.css$/, ""), css as string]));

const products = inline(import.meta.glob("@brand/dist/product-*.css", { query: "?inline", import: "default", eager: true }));
const v9 = inline(import.meta.glob("@brand/dist/v9/*.css", { query: "?inline", import: "default", eager: true }));
const kit = inline(import.meta.glob("@brand/css/kit/*.css", { query: "?inline", import: "default", eager: true }));
const v9Chassis = inline(import.meta.glob("@brand/css/den-v9*.css", { query: "?inline", import: "default", eager: true }));

export const landed = {
  v9Tokens: Object.keys(v9).length > 0,
  v9Chassis: "den-v9" in v9Chassis,
  v9Components: "den-v9-components" in v9Chassis,
};

const FORCE: Array<[RegExp, string]> = [
  [/:hover\b/g, '[data-force~="hover"]'],
  [/:focus-visible\b/g, '[data-force~="focus"]'],
  [/:focus-within\b/g, '[data-force~="focus"]'],
  [/:active\b/g, '[data-force~="pressed"]'],
];
const STATE = /:(hover|focus-visible|focus-within|active)\b/;

/**
 * Only the rules that name a state survive, re-keyed, inside the same layer,
 * media and supports blocks as their source, so they rank exactly as the real
 * state would. Parsed by the browser (CSSOM), not by a regex over the text.
 */
function forcedRules(rules: CSSRuleList): string {
  let out = "";
  for (const rule of Array.from(rules)) {
    if (rule instanceof CSSStyleRule) {
      if (!STATE.test(rule.selectorText)) continue;
      let selector = rule.selectorText;
      for (const [re, to] of FORCE) selector = selector.replace(re, to);
      out += `${selector} { ${rule.style.cssText} }\n`;
    } else if (rule instanceof CSSMediaRule) {
      const inner = forcedRules(rule.cssRules);
      if (inner) out += `@media ${rule.conditionText} {\n${inner}}\n`;
    } else if (rule instanceof CSSSupportsRule) {
      const inner = forcedRules(rule.cssRules);
      if (inner) out += `@supports ${rule.conditionText} {\n${inner}}\n`;
    } else if (typeof CSSLayerBlockRule !== "undefined" && rule instanceof CSSLayerBlockRule) {
      const inner = forcedRules(rule.cssRules);
      if (inner) out += `@layer ${rule.name} {\n${inner}}\n`;
    }
  }
  return out;
}

const forcedCache = new Map<string, string>();
function forced(css: string): string {
  let hit = forcedCache.get(css);
  if (hit === undefined) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css.replace(/@import[^;]+;/g, ""));
    hit = forcedRules(sheet.cssRules);
    forcedCache.set(css, hit);
  }
  return hit;
}

export function Sheets({ product }: { product: string }) {
  const order: Array<[string, string]> = [
    ["core", coreCss],
    ...(v9.core ? ([["v9-core", v9.core]] as Array<[string, string]>) : []),
    [`product-${product}`, products[`product-${product}`] ?? ""],
    // All seven v9 product files: each answers to [data-product="<id>"] as
    // well as :root, so the identity and colour pages can wear all seven side
    // by side; the worn one wins at :root through data-product on <html>.
    ...Object.entries(v9)
      .filter(([name]) => name.startsWith("product-"))
      .map(([name, css]) => [`v9-${name}`, css] as [string, string]),
    ["den", denCss],
    ["ui", uiCss],
    ["shell", shellCss],
    ["palette", paletteCss],
    ...Object.entries(kit).sort(([a], [b]) => a.localeCompare(b)).map(([name, css]) => [`kit-${name}`, css] as [string, string]),
    ...(v9Chassis["den-v9"] ? ([["den-v9", v9Chassis["den-v9"]]] as Array<[string, string]>) : []),
    ["kit", kitCss],
  ];
  const states = ["ui", "shell", "palette", "den-v9", "kit"];
  return (
    <>
      {order.flatMap(([name, css]) => [
        <style key={name} data-sheet={name}>
          {css}
        </style>,
        (states.includes(name) || name.startsWith("kit-")) ? (
          <style key={`forced-${name}`} data-sheet={`forced-${name}`}>
            {forced(css)}
          </style>
        ) : null,
      ])}
    </>
  );
}
