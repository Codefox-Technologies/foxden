import type { ComponentProps } from 'react';
import { cx } from './cx';

/** Styles semantic HTML and markdown output for reading, preserving nested kit components. */
export function Prose({ className, ...props }: ComponentProps<'div'>) {
  return <div {...props} className={cx('fx-prose', className)} />;
}
