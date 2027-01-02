const TYPES: Record<string, string> = Object.fromEntries(
  `txt text/plain|log text/plain|ini text/plain|conf text/plain|cfg text/plain|toml text/plain|yml text/plain|yaml text/plain|sh text/plain|py text/plain|sql text/plain|srt text/plain
md text/markdown|vtt text/vtt|csv text/csv|html text/html|htm text/html|tsv text/tab-separated-values|css text/css|js text/javascript|json application/json|xml application/xml
pdf application/pdf|zip application/zip|gz application/gzip|7z application/x-7z-compressed|tar application/x-tar
doc application/msword|xls application/vnd.ms-excel|ppt application/vnd.ms-powerpoint
docx application/vnd.openxmlformats-officedocument.wordprocessingml.document|xlsx application/vnd.openxmlformats-officedocument.spreadsheetml.sheet
pptx application/vnd.openxmlformats-officedocument.presentationml.presentation|odt application/vnd.oasis.opendocument.text|ods application/vnd.oasis.opendocument.spreadsheet|odp application/vnd.oasis.opendocument.presentation
jpg image/jpeg|jpeg image/jpeg|png image/png|gif image/gif|webp image/webp|avif image/avif|heic image/heic|svg image/svg+xml
mp3 audio/mpeg|m4a audio/mp4|wav audio/wav|ogg audio/ogg|flac audio/flac|mp4 video/mp4|mov video/quicktime|webm video/webm|mkv video/x-matroska`
    .split(/[|\n]/)
    .map((entry) => entry.split(' ') as [string, string])
);

/** From the name only. Browsers are told not to guess, and downloads are never shown as pages. */
export function mimeTypeOf(name: string): string {
  return TYPES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';
}
