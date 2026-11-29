/**
 * Den canon v9 is light only (canon §1, §13), and Cape ships a dark theme. So `data-den="v9"` — the attribute every v9
 * rule is scoped under — is on exactly while Cape draws light: the viewer chose Light, or chose nothing and the OS is
 * light. Dark keeps today's look. The same call sets `data-theme` from the saved choice, so a reload in an explicit
 * theme paints in it rather than in the OS's first.
 *
 * It runs three ways: before first paint (DEN_SCRIPT, in the root layout's <head>), when the OS switches scheme (the
 * listener DEN_SCRIPT adds), and when the viewer picks a theme in the rail (OperatorShell). Self-contained on purpose:
 * DEN_SCRIPT is this function's own source, so the pre-paint script and the toggle can never disagree.
 */
export function syncDen() {
  const root = document.documentElement;
  let saved: string | null = null;
  try { saved = localStorage.getItem("cape-theme"); } catch (e) { /* storage blocked: follow the OS */ }
  if (saved === "light" || saved === "dark") root.setAttribute("data-theme", saved);
  else root.removeAttribute("data-theme");
  const light = saved === "light" || (saved !== "dark" && !matchMedia("(prefers-color-scheme: dark)").matches);
  if (light) root.setAttribute("data-den", "v9");
  else root.removeAttribute("data-den");
}

export const DEN_SCRIPT = `(function(){var s=${syncDen.toString()};s();var q=matchMedia("(prefers-color-scheme: dark)");q.addEventListener("change",s);})();`;
