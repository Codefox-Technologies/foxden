import { ProductLockup, ProductMark } from "@/packages/brand/react/Lockup";
import styles from "./SignInBrand.module.css";

/**
 * The sign-in screens' brand block (design pass phase 7): the Cape mark in the
 * offer card's ring, ringing twice on the South African cadence when the page
 * opens and then still, with signal rings spreading behind the card; the
 * lockup under it. Passed to `SignInScreen` as its `brand` — the shared
 * component is unchanged.
 */
export default function SignInBrand() {
  return <span className={styles.brand}>
    <span className={styles.ring} aria-hidden><span className={styles.ripple} /><span className={styles.ripple} /><span className={styles.face}><ProductMark app="cape" size={52} /></span></span>
    <ProductLockup app="cape" height={26} />
  </span>;
}
