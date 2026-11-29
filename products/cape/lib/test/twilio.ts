import { twilioRecordingDownload, type Transport } from "@/lib/driver/twilio/recording";
import type { ImportConfig } from "@/lib/recording/import";

/** The import config a Twilio instance runs with (`connectTwilio`), with the
 * HTTP transport replaced so a test can see the URL it asked for. */
export function twilioImportConfig(c: { apiKeySid: string; apiKeySecret: string; storageDir: string; download: Transport }): ImportConfig {
  return { storageDir: c.storageDir, downloadRecording: twilioRecordingDownload(c) };
}
