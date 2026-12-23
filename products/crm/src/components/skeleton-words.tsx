/**
 * The real text, transparent, on the skeleton's sweep, so it takes the room the words will and wraps where
 * they will. Put it inside an element with the real text's classes. The outer span is what a flex row lays
 * out.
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
 * `.fx-skel` is a block bar; words are inline, each line a bar of its own, masked to the middle so two
 * lines read as two bars.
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
