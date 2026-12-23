import styles from "./ceremony.module.css";

/**
 * Stays in an embedded ceremony, with the consent text and the legal notices, so a signer in a host app can
 * always tell whose ceremony this is.
 */
export default function PoweredBy({ header = false }: { header?: boolean }) {
  return <p className={header ? styles.poweredByHeader : styles.poweredBy}>Powered by Corsac</p>;
}
