import { Skeleton } from "@/packages/brand/react/Skeleton";
import styles from "./Worklist.module.css";

/**
 * A list loading: rows in the worklist's own grid (mark, caller, keys), so nothing moves when the real rows land. Busy
 * and said in words for a screen reader, but never role=status — the console keeps exactly one, its pill.
 */
export default function RowsSkeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return <div aria-busy="true" data-loading>
    <p className={styles.visuallyHidden}>{label}</p>
    <ol className={styles.list} aria-hidden>{Array.from({ length: rows }, (_, i) => <li key={i} className={styles.item}>
      <span className={styles.mark}><Skeleton width="100%" height="100%" /></span>
      <div className={styles.identity}><Skeleton width="40%" height={10} /><Skeleton width={["55%", "70%", "45%"][i % 3]} height={18} style={{ margin: "8px 0 6px" }} /><Skeleton width="50%" height={12} /></div>
      <div className={styles.side}><Skeleton width={84} height={24} pill /><Skeleton width={88} height={40} /></div>
    </li>)}</ol>
  </div>;
}
