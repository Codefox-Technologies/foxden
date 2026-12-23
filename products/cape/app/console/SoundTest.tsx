"use client";

import { useEffect, useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Slider } from "@/packages/brand/react/Slider";
import { Alert } from "@/packages/brand/react/Notice";
import { CALLER_VOLUME } from "./softphone/leveller";
import { BLUETOOTH } from "./softphone/quality";
import styles from "./Softphone.module.css";

export const ECHO_SECONDS = 20;

export default function SoundTest({ speaker, onSpeaker, mic, onMic, volume, onVolume, testing, onTest, onStop, disabled }: {
  speaker: string | null;
  volume: number;
  onVolume: (db: number) => void;
  /** Null when this line cannot choose a speaker: the picker is hidden. */
  onSpeaker: ((id: string | null) => void) | null;
  /** The microphone calls take: null = the computer's default, or this line cannot choose one. */
  mic: string | null;
  onMic: ((id: string | null) => void) | null;
  testing: boolean;
  /** Null when this line has no echo test (Telnyx): the button is hidden. */
  onTest: (() => void) | null;
  onStop: () => void;
  disabled: boolean;
}) {
  const [devices, setDevices] = useState<Device[]>([]);
  useEffect(() => {
    const read = () => navigator.mediaDevices?.enumerateDevices().then(list =>
      setDevices(list.map(d => ({ kind: d.kind, deviceId: d.deviceId, label: d.label, groupId: d.groupId })))).catch(() => {});
    void read();
    navigator.mediaDevices?.addEventListener?.("devicechange", read);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", read);
  }, []);
  const listed = (kind: string, word: string) => devices
    .filter(d => d.kind === kind && d.deviceId !== "default" && d.deviceId !== "communications")
    .map((d, n) => ({ id: d.deviceId, label: d.label || `${word} ${n + 1}` }));
  const outputs = listed("audiooutput", "Speaker"), inputs = listed("audioinput", "Microphone");
  // A Bluetooth microphone is a warning: its hands-free mode muffles calls.
  const bluetooth = bluetoothInUse(devices, speaker, mic);
  const micBluetooth = bluetooth !== null && BLUETOOTH.test(micInUse(devices, mic)?.label ?? "");
  const apart = micBluetooth ? null : differentDevices(devices, mic, speaker);
  const chosen = speaker && outputs.some(o => o.id === speaker) ? speaker : "";
  const chosenMic = mic && inputs.some(i => i.id === mic) ? mic : "";
  return <div data-sound-test>
    {bluetooth && (micBluetooth
      ? <Alert tone="warning" size="sm" role="note" live="off" data-bluetooth-hint="mic">Your microphone is a Bluetooth headset ({bluetooth}). The other
        person will hear a muffled voice, and so will you: while its microphone is on, Bluetooth turns the sound down to phone quality. Use a wired
        headset for calls.</Alert>
      : <Alert tone="info" size="sm" role="note" live="off" data-bluetooth-hint>Your headset ({bluetooth}) is on Bluetooth. Bluetooth adds a delay
        each way and, while its microphone is on, turns the sound down to phone quality. A wired USB headset is clearer and quicker.</Alert>)}
    {apart && <Alert tone="warning" size="sm" role="note" live="off" data-devices-apart>Your microphone is {apart.mic} but calls play
      through {apart.speaker}. Choose the microphone of the headset you wear so people hear you clearly.</Alert>}
    {onMic && <div className={styles.wrapActions}>
      <label className="fx-label" htmlFor="sound-input">Your microphone</label>
      <select id="sound-input" className="fx-select" value={chosenMic} disabled={testing} onChange={event => onMic(event.target.value || null)}>
        <option value="">The computer’s default</option>
        {inputs.map(i => <option key={i.id} value={i.id}>{i.label}</option>)}
      </select>
    </div>}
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

export function CallerVolumeChoice({ id, volume, onVolume }: { id: string; volume: number; onVolume: (db: number) => void }) {
  return <Slider id={id} label="Caller’s voice" size="sm" min={CALLER_VOLUME.min} max={CALLER_VOLUME.max} step={CALLER_VOLUME.step}
    value={volume} onValueChange={onVolume} format={db => `${db > 0 ? "+" : db < 0 ? "−" : ""}${Math.abs(db)} dB`}
    marks={[{ value: CALLER_VOLUME.min, label: "Quieter" }, { value: 0, label: "0" }, { value: CALLER_VOLUME.max, label: "Louder" }]} />;
}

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

type Device = { kind: string; deviceId: string; label: string; groupId?: string };
const short = (label: string) => label.replace(/^(Default|Communications) - /, "").replace(/\s*\(Bluetooth\)\s*$/i, "").trim() || label;

export function micInUse(devices: readonly Device[], mic: string | null): Device | undefined {
  const inputs = devices.filter(d => d.kind === "audioinput");
  return (mic ? inputs.find(d => d.deviceId === mic) : undefined) ?? inputs.find(d => d.deviceId === "default") ?? inputs[0];
}
function speakerInUse(devices: readonly Device[], speaker: string | null): Device | undefined {
  const outputs = devices.filter(d => d.kind === "audiooutput");
  return (speaker ? outputs.find(d => d.deviceId === speaker) : undefined) ?? outputs.find(d => d.deviceId === "default") ?? outputs[0];
}

/**
 * The Bluetooth device a call would use, by the name the browser gives it (Windows and Chrome say "(Bluetooth)", a hands-free
 * profile "Hands-Free"), or null. A name the browser hides (no permission yet) is never a match.
 */
export function bluetoothInUse(devices: readonly Device[], speaker: string | null, mic: string | null = null): string | null {
  const picked = mic ? devices.find(d => d.kind === "audioinput" && d.deviceId === mic) : undefined;
  const used = devices.filter(d => (d.kind === "audioinput" && (picked ? d === picked : d.deviceId === "default" || d.deviceId === "communications"))
    || (d.kind === "audiooutput" && d.deviceId === (speaker ?? "default")));
  const hit = used.find(d => BLUETOOTH.test(d.label));
  return hit ? short(hit.label) : null;
}

/**
 * The microphone and speaker a call would use, when their group ids differ, or null. Only when the browser names both and gives
 * both a group id: an unknown is never a warning.
 */
export function differentDevices(devices: readonly Device[], mic: string | null, speaker: string | null): { mic: string; speaker: string } | null {
  const input = micInUse(devices, mic), output = speakerInUse(devices, speaker);
  if (!input?.groupId || !output?.groupId || !input.label || !output.label || input.groupId === output.groupId) return null;
  return { mic: short(input.label), speaker: short(output.label) };
}
