"use client";

import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { formatBytes } from '../../shared/src/format/index';
import { cx } from './cx';
import { Icon } from './icons';
import { Button, IconButton } from './controls';
import { Progress } from './Notice';
import { useField } from './Form';
import { fileIcon } from './Attachment';
import { isTypingTarget } from './keys';
import { onFormReset } from './form-reset';
import { useLocale } from './locale';
import { acceptLabel, selectFiles, type FileItem, type FileRejection, type FileRules } from './file-state';

/** Drop, paste or pick, promoted from Fennec's record uploader. This control
 * validates locally but never sends bytes. onFiles feeds a mapping step or
 * the caller's upload transport; FileList displays that transport's status.
 */
export interface FileDropProps extends Omit<ComponentProps<'div'>, 'onChange' | 'children'>, FileRules {
  /** Receives locally accepted files; the caller owns upload transport. */
  onFiles?: (files: File[]) => void;
  /** Receives rejected files and their validation reasons. */
  onReject?: (files: FileRejection<File>[]) => void;
  /** Native file input name used for form submission. */
  name?: string;
  /** Drop-zone prompt; defaults to "Drop or paste a file here". */
  label?: string;
  /** Picker button text; defaults to "Choose file" or "Choose files". */
  chooseLabel?: string;
  /** Blocks picking, dropping and pasting files; defaults to false. */
  disabled?: boolean;
  /** Blocks file changes and disables the native input; defaults to false. */
  readOnly?: boolean;
  /** Shows upload progress wording and blocks new files; defaults to false. */
  uploading?: boolean;
  /** Requires a file before submission; otherwise inherits inputProps.required. */
  required?: boolean;
  /** External upload error displayed alongside local validation failures. */
  error?: string;
  /** Native input attributes and ref. name and accept belong to FileDrop. */
  inputProps?: Omit<ComponentProps<'input'>, 'type' | 'name' | 'accept' | 'multiple' | 'value' | 'defaultValue' | 'disabled'>;
}
/**
 * Accepts files by picker, drop or paste, validates locally and delegates uploading to the caller.
 * @property accept - Comma-separated MIME types or filename extensions accepted by the picker and validation; omitted accepts any type.
 * @property maxSize - Largest accepted file size in bytes; omitted means no size limit.
 * @property multiple - Allows several files in one selection; defaults to false.
 */
export function FileDrop({ accept, maxSize, multiple = false, name, onFiles, onReject, label: suppliedLabel, chooseLabel,
  disabled = false, readOnly = false, uploading = false, required, error, inputProps, className, onDragOver, onDragLeave, onDrop, onPaste, ...props }: FileDropProps) {
  const m = useLocale().messages.files;
  const label = suppliedLabel ?? m.dropOrPaste;
  // The Field context, as every other control in the kit reads it. Without
  // this, a FileDrop inside a Field generated its own id and the Field's label
  // pointed `htmlFor` at an element that did not exist, which is the one thing a label
  // has to get right. `required` and `disabled` come from the field too, so a
  // disabled fieldset reaches the drop zone like it reaches an input.
  const field = useField();
  const auto = useId(), input = useRef<HTMLInputElement>(null), choose = useRef<HTMLButtonElement>(null);
  const [enhanced, setEnhanced] = useState(false), [over, setOver] = useState(false), [validation, setValidation] = useState('');
  const [rejected, setRejected] = useState<FileRejection<File>[]>([]), [selected, setSelected] = useState<string>('');
  const blocked = (disabled || field.disabled) || readOnly || uploading;
  const inputId = inputProps?.id ?? field.id ?? `${auto}-input`, hintId = `${auto}-hint`, errorId = `${auto}-error`;
  useEffect(() => {
    setEnhanced(true);
    const form = input.current?.form;
    if (form) return onFormReset(form, () => { setRejected([]); setSelected(''); setValidation(''); input.current?.setCustomValidity(''); });
  }, []);
  const take = (files: File[], native = false) => {
    if (blocked || !files.length) return;
    setValidation('');
    const result = selectFiles(files, { accept, maxSize, multiple }, m);
    setRejected(result.rejected);
    setSelected(result.accepted.map(file => file.name).join(', '));
    if (input.current) {
      // Keep drop and paste submissions identical to a native pick, including
      // ordinary FormData. Engines without DataTransfer still call onFiles.
      try {
        const transfer = new DataTransfer();
        result.accepted.forEach(file => transfer.items.add(file));
        input.current.files = transfer.files;
      } catch {
        if (!native || result.rejected.length) input.current.value = '';
      }
      input.current.setCustomValidity(result.accepted.length ? '' : result.rejected[0]?.reason ?? '');
    }
    if (result.rejected.length) onReject?.(result.rejected);
    if (result.accepted.length) onFiles?.(result.accepted);
  };
  const hasError = !!error || !!validation || rejected.length > 0;
  return <div {...props} className={cx('fx-file-drop', className)} role="group" aria-label={props['aria-label'] ?? label}
    aria-disabled={blocked || undefined} aria-busy={uploading || undefined} aria-describedby={[props['aria-describedby'], hintId, hasError && errorId].filter(Boolean).join(' ')}
    tabIndex={blocked ? undefined : (props.tabIndex ?? 0)} data-over={!blocked && over || undefined} data-invalid={hasError || undefined} data-enhanced={enhanced || undefined}
    onDragOver={event => { onDragOver?.(event); if (event.defaultPrevented || !event.dataTransfer.types.includes('Files')) return; event.preventDefault(); if (!blocked) setOver(true); }}
    onDragLeave={event => { onDragLeave?.(event); if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
    onDrop={event => { onDrop?.(event); if (event.defaultPrevented) return; event.preventDefault(); setOver(false); take([...event.dataTransfer.files]); }}
    onPaste={event => { onPaste?.(event); if (event.defaultPrevented || blocked || isTypingTarget(event.target) || !event.clipboardData.files.length) return; event.preventDefault(); take([...event.clipboardData.files]); }}>
    <Icon name="upload" />
    <span className="fx-file-label">{label}</span>
    <span id={hintId} className="fx-file-meta">{m.fileHint(acceptLabel(accept, m), maxSize !== undefined ? formatBytes(maxSize) : undefined, multiple)}</span>
    {enhanced && <Button ref={choose} type="button" size="sm" disabled={blocked} onClick={() => input.current?.click()}>{uploading ? m.uploading : chooseLabel ?? (multiple ? m.chooseFiles : m.chooseFile)}</Button>}
    {uploading && <Progress label={m.uploadingFiles} indeterminate size="sm" />}
    <input {...inputProps} id={inputId} ref={element => {
      input.current = element;
      if (typeof inputProps?.ref === 'function') return inputProps.ref(element);
      if (inputProps?.ref) inputProps.ref.current = element;
    }} type="file" className={cx('fx-file-native', inputProps?.className)} name={name} accept={accept} multiple={multiple} required={required ?? inputProps?.required ?? field.required}
      disabled={blocked} aria-disabled={readOnly || undefined} aria-label={inputProps?.['aria-label'] ?? (field.labelId ? undefined : label)}
      aria-describedby={[inputProps?.['aria-describedby'], hintId, hasError && errorId].filter(Boolean).join(' ')} aria-invalid={hasError || inputProps?.['aria-invalid']}
      tabIndex={enhanced ? -1 : undefined}
      onInvalid={event => {
        inputProps?.onInvalid?.(event);
        if (!event.defaultPrevented && enhanced) {
          event.preventDefault();
          setValidation(event.currentTarget.validationMessage);
          choose.current?.focus();
        }
      }}
      onClick={event => { inputProps?.onClick?.(event); if (readOnly) event.preventDefault(); }}
      onChange={event => { if (!blocked) take([...(event.currentTarget.files ?? [])], true); inputProps?.onChange?.(event); }} />
    <span className="fx-file-selection" role="status">{selected}</span>
    {hasError && <div id={errorId} className="fx-form-error" role="alert"><Icon name="alert" size={14} /><div>{error || (rejected.some(r => r.reason === validation) ? '' : validation)}{rejected.map(({ file, reason }, index) => <div key={index}><span title={file.name}>{file.name}</span>: {reason}</div>)}</div></div>}
  </div>;
}

export interface FileListProps extends ComponentProps<'ul'> {
  /** Files and transport status in display order. */
  files: readonly FileItem[];
  /** Called with the file to remove; omit to hide Remove. */
  onRemove?: (file: FileItem) => void;
  /** Called with the failed file to retry; omit to hide Retry. */
  onRetry?: (file: FileItem) => void;
  /** Disables per-file actions. */
  disabled?: boolean;
  /** Message for an empty list; defaults to "No files attached.". */
  emptyLabel?: string;
}
/** Displays attachment metadata, upload progress and optional retry or remove actions. */
export function FileList({ files, onRemove, onRetry, disabled, emptyLabel, className, ...props }: FileListProps) {
  const m = useLocale().messages.files;
  return <ul {...props} className={cx('fx-file-list', className)} aria-label={props['aria-label'] ?? m.files}>
    {!files.length && <li className="fx-file-meta">{emptyLabel ?? m.noFiles}</li>}
    {files.map(file => <li key={file.id} className="fx-file-row" data-status={file.status}>
      <Icon name={fileIcon(file.type)} /><div className="fx-file-detail"><span className="fx-file-name" title={file.name}>{file.name}</span>
        <span className="fx-file-meta">{formatBytes(file.size)}</span>
        {file.status === 'uploading' ? <Progress label={m.uploadingFile(file.name)} value={file.progress} indeterminate={file.progress === undefined} showValue size="sm" />
          : <span className={file.status === 'failed' ? 'fx-form-error' : 'fx-file-meta'}>{file.status === 'done' ? <><Icon name="check" size={14} />{m.uploaded}</> : file.status === 'failed' ? <><Icon name="alert" size={14} />{file.error || m.uploadFailed}</> : m.readyToUpload}</span>}
      </div><div className="fx-file-actions">
        {file.status === 'failed' && onRetry && <Button type="button" size="sm" disabled={disabled} aria-label={m.retryFile(file.name)} onClick={() => onRetry(file)}>{m.retry}</Button>}
        {onRemove && <IconButton type="button" className="fx-btn-sm" disabled={disabled} aria-label={m.removeFile(file.name)} onClick={() => onRemove(file)}><Icon name="x" /></IconButton>}
      </div>
    </li>)}
  </ul>;
}

export interface ImageUploadProps extends Omit<FileDropProps, 'onFiles' | 'multiple' | 'onChange' | 'defaultValue'> {
  /** Remote URL or a locally chosen File. Local object URLs are revoked here. */
  value?: string | File | null;
  /** Initial remote URL or local File; defaults to null. */
  defaultValue?: string | File | null;
  /** Called with the selected File, or null when removed. */
  onValueChange?: (value: File | null) => void;
  /** Preview shape; defaults to "square". */
  shape?: 'square' | 'round';
}
/**
 * Combines a single-image picker and preview with controlled or uncontrolled file state.
 * @property accept - Comma-separated MIME types or filename extensions accepted for the preview; defaults to "image/*".
 * @property maxSize - Largest accepted image size in bytes; omitted means no size limit.
 */
export function ImageUpload({ value, defaultValue = null, onValueChange, shape = 'square', label: suppliedLabel, accept = 'image/*', disabled, readOnly, uploading, className, ...props }: ImageUploadProps) {
  const m = useLocale().messages.files;
  const label = suppliedLabel ?? m.imageLabel;
  const [own, setOwn] = useState(defaultValue), [localUrl, setLocalUrl] = useState<{ file: File; url: string } | null>(null), [revision, setRevision] = useState(0), [broken, setBroken] = useState(false);
  const frame = useRef<HTMLDivElement>(null), selected = value === undefined ? own : value;
  useEffect(() => {
    setBroken(false);
    if (!selected || typeof selected === 'string') { setLocalUrl(null); return; }
    const url = URL.createObjectURL(selected);
    setLocalUrl({ file: selected, url });
    return () => URL.revokeObjectURL(url);
  }, [selected]);
  useEffect(() => {
    const form = frame.current?.closest('form');
    if (form) return onFormReset(form, () => { if (value === undefined) setOwn(defaultValue); setRevision(n => n + 1); });
  }, [value, defaultValue]);
  const change = (next: File | null) => { if (value === undefined) setOwn(next); onValueChange?.(next); if (!next) setRevision(n => n + 1); };
  const url = typeof selected === 'string' ? selected : localUrl?.file === selected ? localUrl.url : undefined;
  return <div ref={frame} className={cx('fx-image-upload', className)} data-shape={shape}>
    {selected && <div className="fx-image-preview">
      {url && !broken ? <img src={url} alt={label} onError={() => setBroken(true)} /> : <span className="fx-file-meta">{broken ? m.previewUnavailable : m.preparingPreview}</span>}
      <Button type="button" size="sm" disabled={disabled || readOnly || uploading} onClick={() => change(null)}>{m.remove}</Button>
    </div>}
    <FileDrop {...props} key={revision} accept={accept} label={label} chooseLabel={selected ? m.replace : m.chooseImage} disabled={disabled} readOnly={readOnly} uploading={uploading} onFiles={files => change(files[0] ?? null)} />
  </div>;
}
