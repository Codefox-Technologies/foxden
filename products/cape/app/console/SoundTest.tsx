"use client";

import { useEffect, useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Slider } from "@/packages/brand/react/Slider";
import { Alert } from "@/packages/brand/react/Notice";
import { CALLER_VOLUME } from "./softphone/leveller";
import styles from "./Softphone.module.css";

/** How long "Test my headset" runs before it hangs up by itself. */
export const ECHO_SECONDS = 20;

/**
 * The fault sits between Twilio and her
 * ears, so the console lets her check that part herself while she waits for calls. She picks the speaker the call
 * plays through (Windows can move its default when a USB hub also drives a screen), plays a short tone on it, and runs
 * a 20-second echo of her own voice through the line a call uses. Each echo files a sound report, as a call does, so
 * every device she tries leaves a record on our side and she has nothing to send.
 */
export default function SoundTest({ speaker, onSpeaker, volume, onVolume, testing, onTest, onStop, disabled }: {
  speaker: string | null;
  /** How loud the caller plays, in dB, on every line. */
  volume: number;
  onVolume: (db: number) => void;
  /** Null when this line cannot choose a speaker (Telnyx): the picker is hidden. */
  onSpeaker: ((id: string | null) => void) | null;
  testing: boolean;
  /** Null when this line has no echo test (Telnyx): the button is hidden. */
  onTest: (() => void) | null;
  onStop: () => void;
  disabled: boolean;
}) {
  const [outputs, setOutputs] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    if (!onSpeaker) return;
    const read = () => navigator.mediaDevices?.enumerateDevices().then(list => setOutputs(list
      .filter(d => d.kind === "audiooutput" && d.deviceId !== "default" && d.deviceId !== "communications")
      .map((d, n) => ({ id: d.deviceId, label: d.label || `Speaker ${n + 1}` })))).catch(() => {});
    void read();
    navigator.mediaDevices?.addEventListener?.("devicechange", read);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", read);
  }, [onSpeaker]);
  // Name a Bluetooth microphone or speaker.
  const [bluetooth, setBluetooth] = useState<string | null>(null);
  useEffect(() => {
    const read = () => navigator.mediaDevices?.enumerateDevices().then(list => setBluetooth(bluetoothInUse(list, speaker))).catch(() => {});
    void read();
    navigator.mediaDevices?.addEventListener?.("devicechange", read);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", read);
  }, [speaker]);
  // A remembered speaker that is unplugged now plays on the default; the picker says so rather than naming it.
  const chosen = speaker && outputs.some(o => o.id === speaker) ? speaker : "";
  return <div data-sound-test>
    {bluetooth && <Alert tone="info" size="sm" role="note" live="off" data-bluetooth-hint>Your headset ({bluetooth}) is on Bluetooth. Bluetooth adds a delay
      each way and, while its microphone is on, turns the sound down to phone quality. A wired USB headset is clearer and quicker.</Alert>}
    {onSpeaker && <div className={styles.wrapActions}>
      <label className="fx-label" htmlFor="sound-output">Calls play through</label>
      <select id="sound-output" className="fx-select" value={chosen} disabled={testing} onChange={event => onSpeaker(event.target.value || null)}>
        <option value="">The computer’s default</option>
        {outputs.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
      <Button size="sm" disabled={testing} onClick={() => void playTone(chosen || null)}>Play a test sound</Button>
    </div>}
    <CallerVolumeChoice id="caller-volume" volume={volume} onVolume={onVolume} />
    {onTest && <div className={styles.wrapActions}>
      {testing ? <Button size="sm" onClick={onStop}>Stop the test</Button> : <Button size="sm" disabled={disabled} onClick={onTest}>Test my headset</Button>}
      <p className={styles.secondary} style={{ margin: 0 }} aria-live="polite">{testing
        ? `Speak now: your voice comes back the way a caller’s reaches you. It stops by itself after ${ECHO_SECONDS} seconds.`
        : `Hear yourself through the line a call uses, for ${ECHO_SECONDS} seconds. No one is called.`}</p>
    </div>}
  </div>;
}

/** How loud the caller's voice plays, in dB, while she waits and on a call (`leveller.ts`); arrow keys
 * move it a step, Page Up and Page Down ten. */
export function CallerVolumeChoice({ id, volume, onVolume }: { id: string; volume: number; onVolume: (db: number) => void }) {
  return <Slider id={id} label="Caller’s voice" size="sm" min={CALLER_VOLUME.min} max={CALLER_VOLUME.max} step={CALLER_VOLUME.step}
    value={volume} onValueChange={onVolume} format={db => `${db > 0 ? "+" : db < 0 ? "−" : ""}${Math.abs(db)} dB`}
    marks={[{ value: CALLER_VOLUME.min, label: "Quieter" }, { value: 0, label: "0" }, { value: CALLER_VOLUME.max, label: "Louder" }]} />;
}

/** A short, soft tone on the chosen output (`setSinkId`; a browser without it plays on the default). */
async function playTone(id: string | null): Promise<void> {
  const rate = 16000, seconds = 0.8, samples = Math.round(rate * seconds);
  const wav = new DataView(new ArrayBuffer(44 + samples * 2));
  const ascii = (at: number, word: string) => [...word].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, "RIFF"); wav.setUint32(4, 36 + samples * 2, true); ascii(8, "WAVEfmt "); wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); wav.setUint16(22, 1, true); wav.setUint32(24, rate, true); wav.setUint32(28, rate * 2, true);
  wav.setUint16(32, 2, true); wav.setUint16(34, 16, true); ascii(36, "data"); wav.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) {
    const fade = Math.min(1, i / 800, (samples - i) / 800);
    wav.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * 660 * i / rate) * 0.3 * fade * 32767), true);
  }
  const audio = new Audio(URL.createObjectURL(new Blob([wav.buffer], { type: "audio/wav" })));
  const sink = audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
  if (id && sink.setSinkId) await sink.setSinkId(id).catch(() => {});
  audio.onended = () => URL.revokeObjectURL(audio.src);
  await audio.play().catch(() => {});
}

type Device = { kind: string; deviceId: string; label: string };
const BLUETOOTH = /bluetooth|hands-?free/i;
/**
 * The Bluetooth device a call would use, by the name the browser gives it (Windows and Chrome say "(Bluetooth)", a
 * hands-free profile "Hands-Free"), or null: the default and communications microphones, and the speaker she chose
 * (else the default one). A name the browser hides (no permission yet) is never a match. Short: the name without the
 * browser's "Default - " or "Communications - " prefix and the "(Bluetooth)" suffix.
 */
export function bluetoothInUse(devices: readonly Device[], speaker: string | null): string | null {
  const used = devices.filter(d => (d.kind === "audioinput" && (d.deviceId === "default" || d.deviceId === "communications"))
    || (d.kind === "audiooutput" && d.deviceId === (speaker ?? "default")));
  const hit = used.find(d => BLUETOOTH.test(d.label));
  return hit ? hit.label.replace(/^(Default|Communications) - /, "").replace(/\s*\(Bluetooth\)\s*$/i, "").trim() || hit.label : null;
}
