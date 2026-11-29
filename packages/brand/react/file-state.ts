/** Files and editable string lists, without browser or transport dependencies.
 * Limits are bytes. Status belongs to the caller that performs the upload.
 * The words are messages.files, passed in as the last argument.
 */
import { FILES_MESSAGES, type FilesMessages } from './messages/files.ts';

/** The words the file rules speak. */
export type FileWords = Pick<FilesMessages, 'images' | 'audio' | 'video' | 'acceptOnly' | 'anyFileType' | 'overMegabytes' | 'overBytes' | 'oneAtATime'>;
export interface FileLike { name: string; type: string; size: number }
export type FileStatus = 'queued' | 'uploading' | 'done' | 'failed';
export interface FileItem extends FileLike {
  id: string;
  status: FileStatus;
  /** Omit progress when the transport cannot report a total. */
  progress?: number;
  error?: string;
}
export interface FileRules { accept?: string; maxSize?: number; multiple?: boolean }
export interface FileRejection<T extends FileLike = FileLike> { file: T; reason: string }

export function matchesAccept(file: Pick<FileLike, 'name' | 'type'>, accept = ''): boolean {
  const rules = accept.toLowerCase().split(',').map(rule => rule.trim()).filter(Boolean);
  const type = (file.type.toLowerCase().split(';')[0] ?? '').trim();
  return rules.length === 0 || rules.some(rule => rule.startsWith('.')
    ? file.name.toLowerCase().endsWith(rule)
    : rule === '*/*' || (rule.endsWith('/*') ? type.startsWith(rule.slice(0, -1)) : type === rule));
}

/** Human names for native accept tokens, also shown before choosing a file. */
export function acceptLabel(accept = '', words: FileWords = FILES_MESSAGES): string {
  const names = [...new Set(accept.split(',').map(rule => {
    const token = rule.trim().toLowerCase();
    if (!token || token === '*/*') return '';
    if (token === 'image/*') return words.images;
    if (token === 'audio/*') return words.audio;
    if (token === 'video/*') return words.video;
    return (token.startsWith('.') ? token.slice(1) : token.split('/')[1] ?? token).toUpperCase().replace('JPEG', 'JPG');
  }).filter(Boolean))];
  return names.length ? words.acceptOnly(names) : words.anyFileType;
}

export function fileProblem(file: FileLike, { accept, maxSize }: FileRules = {}, words: FileWords = FILES_MESSAGES): string | undefined {
  if (!matchesAccept(file, accept)) return acceptLabel(accept, words);
  if (maxSize !== undefined && file.size > Math.max(0, maxSize)) {
    const mb = maxSize / (1024 * 1024);
    return maxSize >= 1024 * 1024 ? words.overMegabytes(Number(mb.toFixed(2))) : words.overBytes(Math.max(0, maxSize));
  }
}

export function selectFiles<T extends FileLike>(files: readonly T[], rules: FileRules = {}, words: FileWords = FILES_MESSAGES) {
  const accepted: T[] = [], rejected: FileRejection<T>[] = [];
  for (const file of files) {
    const reason = fileProblem(file, rules, words) ?? (!rules.multiple && accepted.length ? words.oneAtATime : undefined);
    if (reason) rejected.push({ file, reason }); else accepted.push(file);
  }
  return { accepted, rejected };
}

export type FileEvent = { type: 'start' } | { type: 'progress'; value: number } | { type: 'done' } | { type: 'fail'; error: string } | { type: 'retry' };
/** Late progress cannot overwrite completion; only failed files can be retried. */
export function transitionFile<T extends FileItem>(file: T, event: FileEvent): T {
  if (event.type === 'start' && file.status === 'queued') return { ...file, status: 'uploading', error: undefined, progress: undefined };
  if (event.type === 'retry' && file.status === 'failed') return { ...file, status: 'queued', error: undefined, progress: undefined };
  if (file.status !== 'uploading') return file;
  if (event.type === 'progress' && Number.isFinite(event.value)) return { ...file, progress: Math.max(file.progress ?? 0, Math.min(100, Math.max(0, event.value))) };
  if (event.type === 'done') return { ...file, status: 'done', progress: 100, error: undefined };
  if (event.type === 'fail') return { ...file, status: 'failed', error: event.error, progress: undefined };
  return file;
}

export type ListValidator = (value: string, index: number, values: readonly string[]) => string | undefined | null;
export function validateList(values: readonly string[], validate?: ListValidator): Array<string | undefined> {
  return values.map((value, index) => validate?.(value, index, values) || undefined);
}
export function addListEntry(values: readonly string[], index = values.length, value = ''): string[] {
  const at = Math.max(0, Math.min(values.length, index));
  return [...values.slice(0, at), value, ...values.slice(at)];
}
export function removeListEntry(values: readonly string[], index: number): string[] {
  return values.filter((_, at) => at !== index);
}
