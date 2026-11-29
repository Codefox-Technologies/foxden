/**
 * Whether this browser can draw the graph in three dimensions (`orbit.ts`): WebGL2 is there and a context can
 * actually be made (a blocklisted GPU, a disabled flag or a sandboxed frame says yes to the API and no to the
 * context). False on the server, so a first render never assumes 3D. Asked once per page and remembered; the probe's
 * context is let go at once, since a page has only so many.
 */
let known: boolean | null = null;

export function supports3d(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  if (known !== null) return known;
  try {
    if (typeof window.WebGL2RenderingContext === "undefined") return (known = false);
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl2", { failIfMajorPerformanceCaveat: false });
    known = !!gl;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    known = false;
  }
  return known;
}
