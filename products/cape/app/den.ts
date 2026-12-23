/**
 * The v9 look is light only, and Cape ships a dark theme, so `data-den="v9"` is on exactly while Cape draws light. Self-contained
 * on purpose: DEN_SCRIPT is this function's own source, run before first paint, so it and the toggle can never disagree.
 */
export function syncDen() {
  const root = document.documentElement;
  let saved: string | null = null;
  try { saved = localStorage.getItem("cape-theme"); } catch (e) { }
  if (saved === "light" || saved === "dark") root.setAttribute("data-theme", saved);
  else root.removeAttribute("data-theme");
  const light = saved === "light" || (saved !== "dark" && !matchMedia("(prefers-color-scheme: dark)").matches);
  if (light) root.setAttribute("data-den", "v9");
  else root.removeAttribute("data-den");
}

export const DEN_SCRIPT = `(function(){var s=${syncDen.toString()};s();var q=matchMedia("(prefers-color-scheme: dark)");q.addEventListener("change",s);})();`;
