/** The words of FileDrop, FileList, ImageUpload, Attachment and their file
 * rules: LocaleProvider's messages.files. A function receives what it must
 * place in the sentence, so a translation can reorder or pluralise it. */
export interface FilesMessages {
  /** The drop zone's prompt when the caller names none. */
  dropOrPaste: string;
  /** The line under the prompt: the accepted types (as acceptLabel says them), the size limit already formatted, and whether several files may come at once. */
  fileHint: (types: string, maxSize: string | undefined, multiple: boolean) => string;
  /** The picker button while uploading, and its two idle labels when the caller names none. */
  uploading: string;
  chooseFiles: string;
  chooseFile: string;
  /** The progress bar's name while uploading. */
  uploadingFiles: string;
  /** The accepted types by family, then the list of types allowed, then any type. */
  images: string;
  audio: string;
  video: string;
  /** Given the type names in order. */
  acceptOnly: (types: readonly string[]) => string;
  anyFileType: string;
  /** A file over the limit, given the limit in megabytes or in bytes. */
  overMegabytes: (megabytes: number) => string;
  overBytes: (bytes: number) => string;
  /** A second file where only one may come. */
  oneAtATime: string;
  /** The file list: its empty line, its name, and each row's states and actions, given the file's name. */
  noFiles: string;
  files: string;
  uploadingFile: (name: string) => string;
  uploaded: string;
  uploadFailed: string;
  readyToUpload: string;
  retry: string;
  retryFile: (name: string) => string;
  removeFile: (name: string) => string;
  /** ImageUpload: its label when the caller names none, the preview's two waiting lines and its buttons. */
  imageLabel: string;
  previewUnavailable: string;
  preparingPreview: string;
  remove: string;
  replace: string;
  chooseImage: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const FILES_MESSAGES: FilesMessages = {
  dropOrPaste: 'Drop or paste a file here',
  fileHint: (types, maxSize, multiple) => `${types}${maxSize !== undefined ? `, up to ${maxSize}` : ''}${multiple ? '. Several files allowed.' : ''}`,
  uploading: 'Uploading',
  chooseFiles: 'Choose files',
  chooseFile: 'Choose file',
  uploadingFiles: 'Uploading files',
  images: 'Images',
  audio: 'Audio',
  video: 'Video',
  acceptOnly: types => `${types.join(', ')} only`,
  anyFileType: 'Any file type',
  overMegabytes: megabytes => `Over ${megabytes} MB`,
  // Past a kilobyte, in the unit the drop zone's own hint uses ("up to 512 KB"), never a count of bytes.
  overBytes: bytes => bytes >= 1024 ? `Over ${Number((bytes / 1024).toFixed(1))} KB` : `Over ${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`,
  oneAtATime: 'Choose one file at a time',
  noFiles: 'No files attached.',
  files: 'Files',
  uploadingFile: name => `Uploading ${name}`,
  uploaded: 'Uploaded',
  uploadFailed: 'Upload failed',
  readyToUpload: 'Ready to upload',
  retry: 'Retry',
  retryFile: name => `Retry ${name}`,
  removeFile: name => `Remove ${name}`,
  imageLabel: 'Company logo',
  previewUnavailable: 'Preview unavailable',
  preparingPreview: 'Preparing preview',
  remove: 'Remove',
  replace: 'Replace',
  chooseImage: 'Choose image',
};
