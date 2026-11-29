/** Recording offsets are seconds. No clock, player or DOM is needed to seek. */
export function currentAt(utterances: readonly { at: number }[], time: number): number {
  if (!Number.isFinite(time)) return -1;
  let current = -1;
  for (let i = 0; i < utterances.length; i++) {
    if (utterances[i]!.at <= time && (current < 0 || utterances[i]!.at >= utterances[current]!.at)) current = i;
  }
  return current;
}

/** A seekable clock, including pre-roll and recordings longer than an hour. */
export function timecode(seconds: number): string {
  if (!Number.isFinite(seconds)) return '0:00';
  const total = Math.floor(Math.abs(seconds));
  const minutes = Math.floor(total / 60);
  const rest = String(total % 60).padStart(2, '0');
  const clock = minutes < 60 ? `${minutes}:${rest}` : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${rest}`;
  return `${seconds < 0 ? '-' : ''}${clock}`;
}
