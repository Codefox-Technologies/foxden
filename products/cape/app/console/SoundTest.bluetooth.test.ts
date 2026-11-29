import { describe, expect, it, vi } from "vitest";

vi.mock("./softphone/leveller", () => ({ CALLER_VOLUME: { min: -6, max: 18, step: 1 } }));
const { bluetoothInUse } = await import("./SoundTest");

// Bastian's self-call ran on a Bluetooth headset in its hands-free mode; the sound test now says so.
const mic = (deviceId: string, label: string) => ({ kind: "audioinput", deviceId, label });
const out = (deviceId: string, label: string) => ({ kind: "audiooutput", deviceId, label });

describe("bluetoothInUse", () => {
  it("names a Bluetooth microphone the call would use, as Windows labels it", () => {
    expect(bluetoothInUse([mic("communications", "Communications - Headset (WH-CH720N) (Bluetooth)"), out("default", "Default - Speakers (Realtek)")], null))
      .toBe("Headset (WH-CH720N)");
    expect(bluetoothInUse([mic("default", "Default - Hands-Free AG Audio (Jabra)")], null)).toBe("Hands-Free AG Audio (Jabra)");
  });
  it("names the chosen speaker, else the default one, when it is Bluetooth", () => {
    const list = [mic("default", "Default - Microphone (USB Headset)"), out("default", "Default - Headphones (WH-CH720N) (Bluetooth)"), out("spk1", "Speakers (Realtek)")];
    expect(bluetoothInUse(list, null)).toBe("Headphones (WH-CH720N)");
    expect(bluetoothInUse(list, "spk1")).toBeNull();
  });
  it("says nothing for a wired headset, a device the call would not use, or a name the browser hides", () => {
    expect(bluetoothInUse([mic("default", "Default - Headset Microphone (Logi USB Headset)"), mic("abc", "Headset (Bluetooth)"), out("default", "")], null)).toBeNull();
    expect(bluetoothInUse([], null)).toBeNull();
  });
});
