/**
 * How long one recording may take to arrive, body included: an hour of two-channel WAV is about 115 MB. The import runs beside the engine's
 * tick, so waiting costs no call.
 */
export const RECORDING_DOWNLOAD_MS = 180_000;
