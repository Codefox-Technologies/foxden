import styles from "./history.module.css";

/** The marks the reading view uses, said once above it. */
export function DiffLegend() {
  return (
    <p className={`${styles.legend} ${styles.diff}`}>
      <span>
        <ins>Added</ins> words and blocks
      </span>
      <span>
        <del>Removed</del> words and blocks
      </span>
    </p>
  );
}

/** The raw markdown diff: `lineDiff`'s hunks, a line each, marked by what happened to it. */
export function RawDiff({ diff }: { diff: string }) {
  return (
    <pre className={styles.raw} role="region" aria-label="Markdown diff" tabIndex={0}>
      {diff.split("\n").map((line, i) => (
        <span key={i} data-line={line[0] === "+" || line[0] === "-" || line[0] === "@" ? line[0] : " "}>
          {line}
        </span>
      ))}
    </pre>
  );
}
