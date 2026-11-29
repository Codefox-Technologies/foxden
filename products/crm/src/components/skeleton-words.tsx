/**
 * Words the skeleton knows (a screen's name, its line, a hint), drawn in
 * outline: the real text, transparent, on the skeleton's sweep. It takes the
 * room the words will and wraps where they will at every width, each line a
 * bar, so a line that runs to two on a phone is two here too (Corwin).
 * Put it inside an element with the real text's classes. The outer span is
 * what a flex row lays out, so the words inside stay a run of lines.
 */
export function SkeletonWords({ children }: { children: string }) {
  return (
    <span aria-hidden="true">
      <span className="fx-skel" style={WORDS}>
        {children}
      </span>
    </span>
  );
}

/**
 * `.fx-skel` is a block bar; words are inline, each line a bar of its own,
 * masked to the middle of the line so two lines read as two bars, not a block.
 */
const WORDS = {
  display: "inline",
  height: "auto",
  color: "transparent",
  userSelect: "none",
  boxDecorationBreak: "clone",
  WebkitBoxDecorationBreak: "clone",
  maskImage: "linear-gradient(transparent 18%, #000 18% 82%, transparent 82%)",
} as const;
