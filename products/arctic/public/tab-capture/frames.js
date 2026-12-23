// The audio thread's half of a tab capture (lib/tab-capture/capture.ts): hands the page 16 kHz mono blocks. Messages
// are not slowed down in a background tab as timers are, and wait their turn when the page is busy.
const BLOCK = 4096;

class Frames extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(BLOCK);
    this.at = 0;
  }

  process(inputs) {
    const input = inputs[0];
    const channels = input ? input.length : 0;
    // A muted or silent source still advances the clock, so both channels keep one timeline.
    for (let i = 0; i < 128; i++) {
      let v = 0;
      for (let c = 0; c < channels; c++) v += input[c][i];
      this.block[this.at++] = channels > 1 ? v / channels : v;
    }
    if (this.at === BLOCK) {
      this.port.postMessage(this.block, [this.block.buffer]);
      this.block = new Float32Array(BLOCK);
      this.at = 0;
    }
    return true;
  }
}

registerProcessor("arctic-frames", Frames);
