// Fennec's density knob (Dorian: "the CRM looks way better at 90% zoom").
//
// Every length Fennec's stylesheet draws in px — its own CSS, the den chassis
// and control layer it imports from packages/brand, the shell, and Tailwind's
// arbitrary values (`text-[11px]`, `h-[46px]`) — is rewritten as rem here, after
// Tailwind has expanded them. So the root font size in globals.css scales the
// whole app the way the browser's zoom does, and the other den products, which
// import the same files through their own builds, are untouched.
//
// Left in px, on purpose:
// - anything of 1px or less: hairlines stay one device pixel;
// - borders, outlines and the focus ring's width and offset: a 2px ring must
//   not thin to 1.8px;
// - anything under a `pointer: coarse` media query: the touch register's 44px
//   targets and the 16px that stops iOS zooming into a field are physical;
// - a value holding a url(), whose data URI is not a length.
// Media query conditions are at-rule params, not declarations, so breakpoints
// stay where they are.

// The whole number, exponent included: `rounded-full` is 3.40282e38px once minified.
const PX = /(?<![\w.-])(-?\d*\.?\d+(?:e[+-]?\d+)?)px\b/gi;
const PHYSICAL = /^(border(?!.*radius).*|outline.*|--fx-focus-(width|offset))$/;

function underCoarsePointer(node) {
  for (let parent = node.parent; parent; parent = parent.parent)
    if (parent.type === "atrule" && parent.name === "media" && /coarse/.test(parent.params)) return true;
  return false;
}

/** "12px" → "0.75rem"; 1px and less unchanged. */
function toRem(value) {
  return value.replace(PX, (match, number) => {
    const px = Number(number);
    return Math.abs(px) <= 1 ? match : `${Number((px / 16).toFixed(5))}rem`;
  });
}

module.exports = () => ({
  postcssPlugin: "fennec-px-to-rem",
  Declaration(decl) {
    if (!decl.value.includes("px") || PHYSICAL.test(decl.prop) || decl.value.includes("url(")) return;
    if (underCoarsePointer(decl)) return;
    decl.value = toRem(decl.value);
  },
});
module.exports.postcss = true;
module.exports.toRem = toRem;
