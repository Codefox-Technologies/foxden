import { ProductLockup, ProductMark } from "@/packages/brand/react/Lockup";
import styles from "./SignInBrand.module.css";

export default function SignInBrand() {
  return <span className={styles.brand}>
    <span className={styles.ring} aria-hidden><span className={styles.ripple} /><span className={styles.ripple} /><span className={styles.face}><ProductMark app="cape" size={52} /></span></span>
    <ProductLockup app="cape" height={26} />
  </span>;
}
