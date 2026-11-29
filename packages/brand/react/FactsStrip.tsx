import { KeyFacts, type KeyFactsProps } from './Frame';
import { cx } from './cx';

export type FactsStripProps = KeyFactsProps;
/** A full-width, wrapping facts band that borrows its host’s ground and keeps row starts free of dividers. */
export function FactsStrip({ className, ...props }: FactsStripProps) {
  return <KeyFacts {...props} className={cx('fx-facts-strip', className)} />;
}
