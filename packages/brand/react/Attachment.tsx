import { cloneElement, isValidElement, type ComponentProps, type ReactElement } from 'react';
import { formatBytes } from '../../shared/src/format/index';
import { cx } from './cx';
import { slot } from './slot';
import { Icon, type IconName } from './icons';
import { IconButton } from './controls';
import { FILES_MESSAGES, type FilesMessages } from './messages/files';

/** A file already attached to a record or message. The link owns navigation;
 * Remove is a sibling button so interactive elements never nest.
 */
export function fileIcon(type = ''): IconName {
  return type.startsWith('image/') ? 'image' : type.startsWith('audio/') ? 'audio' : 'file';
}
export interface AttachmentProps extends Omit<ComponentProps<'div'>, 'children'> {
  /** File name displayed on the attachment. */
  name: string;
  /** File size in bytes. */
  size?: number;
  /** MIME type used to choose the file icon. */
  type?: string;
  /** Download URL; omitted for an attachment without a link. */
  href?: string;
  /** Called when Remove is pressed; omit to hide the button. */
  onRemove?: () => void;
  /** Attachment presentation; defaults to "chip". */
  variant?: 'chip' | 'card';
  /** Disables the Remove button. */
  disabled?: boolean;
  /** Uses the child link element as the download target. */
  asChild?: boolean;
  /** Custom link element receiving the attachment content when asChild is true. */
  children?: ReactElement<ComponentProps<'a'>>;
  /** Native link props, including download, target and a React 19 ref. */
  linkProps?: Omit<ComponentProps<'a'>, 'children' | 'href'>;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<FilesMessages>;
}
/** Displays an attached file as a download target with an optional separate Remove action. */
export function Attachment({ name, size, type, href, onRemove, variant = 'chip', disabled, linkProps, asChild, children, words, className, ...props }: AttachmentProps) {
  const m = { ...FILES_MESSAGES, ...words };
  const content = <><Icon name={fileIcon(type)} /><span className="fx-file-name" title={name}>{name}</span>{size !== undefined && <span className="fx-file-meta">{formatBytes(size)}</span>}{(href || asChild) && <Icon name="download" size={14} />}</>;
  return <div {...props} className={cx('fx-attachment', className)} data-variant={variant}>
    {asChild && isValidElement(children) ? slot(cloneElement(children, { children: content }), { ...linkProps, className: cx('fx-attachment-link', linkProps?.className) }) : href ? <a {...linkProps} href={href} download={linkProps?.download ?? true} className={cx('fx-attachment-link', linkProps?.className)}>{content}</a> : <span className="fx-attachment-link">{content}</span>}
    {onRemove && <IconButton type="button" className="fx-btn-sm" aria-label={m.removeFile(name)} disabled={disabled} onClick={onRemove}><Icon name="x" /></IconButton>}
  </div>;
}
