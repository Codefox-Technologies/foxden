import { Loading, SkeletonCard, SkeletonText } from "@/packages/brand/react/Skeleton";
import styles from "./Admin.module.css";

export default function SettingsLoading() {
  return <Loading><div className={styles.stack}><SkeletonText lines={2} /><SkeletonCard lines={3} /><SkeletonCard lines={3} /></div></Loading>;
}
