import styles from "./ceremony.module.css";

/**
 * The attribution an embedded ceremony keeps in place of its own chrome (the
 * document title bar, the fox). It stays, with the consent text and the legal
 * notices, so a signer in a host app can always tell whose ceremony this is.
 */
export default function PoweredBy({ header = false }: { header?: boolean }) {
  return <p className={header ? styles.poweredByHeader : styles.poweredBy}>Powered by Corsac</p>;
}
