// Some mobile/embedded browsers can play PCM audio but expose no Web Audio
// API. Render exactly the same brief triangle cues locally. No network fetch.
const rate = 22050;
export function pcmCue(notes: [number, number][], strike?: number) {
  const end = Math.max(0.015, ...notes.map(([, at]) => at + 0.2), strike == null ? 0 : strike + 0.28);
  const len = Math.ceil(rate * end),
    data = new DataView(new ArrayBuffer(44 + 2 * len));
  const text = (pos: number, value: string) => {
    for (let i = 0; i < value.length; i++) data.setUint8(pos + i, value.charCodeAt(i));
  };
  const u32 = (pos: number, n: number) => data.setUint32(pos, n, true);
  const u16 = (pos: number, n: number) => data.setUint16(pos, n, true);
  text(0, "RIFF");
  u32(4, 36 + 2 * len);
  text(8, "WAVEfmt ");
  u32(16, 16);
  u16(20, 1);
  u16(22, 1);
  u32(24, rate);
  u32(28, 2 * rate);
  u16(32, 2);
  u16(34, 16);
  text(36, "data");
  u32(40, 2 * len);
  let phase = 0;
  for (let j = 0; j < len; j++) {
    const time = j / rate;
    let value = 0;
    for (const [freq, offset] of notes) {
      const t = time - offset;
      if (t < 0 || t >= 0.2) continue;
      const gain = 0.085 * (t < 0.006 ? t / 0.006 : Math.pow(0.0001 / 0.085, (t - 0.006) / 0.184));
      value += gain * (1 - 4 * Math.abs(((t * freq + 0.25) % 1) - 0.5));
    }
    if (strike != null && time >= strike) {
      const t = time - strike;
      phase += ((2 * Math.PI) / rate) * 190 * Math.pow(52 / 190, Math.min(1, t / 0.105));
      value +=
        Math.sin(phase) *
        0.19 *
        (t < 0.006 ? t / 0.006 : Math.pow(0.0001 / 0.19, (t - 0.006) / 0.254));
    }
    data.setInt16(44 + j * 2, Math.round(32767 * Math.max(-1, Math.min(1, value))), true);
  }
  return new Blob([data.buffer], { type: "audio/wav" });
}

export class LocalAudio {
  private element = new Audio();
  private src = "";
  private unavailable: () => void;
  constructor(unavailable: () => void) {
    this.unavailable = unavailable;
  }
  play(notes: [number, number][], strike?: number) {
    if (this.src) URL.revokeObjectURL(this.src);
    this.src = URL.createObjectURL(pcmCue(notes, strike));
    this.element.src = this.src;
    void this.element.play()?.catch((error: unknown) => {
      // Some ports advertise WAV support but have no installed media
      // decoder. A denied gesture or an interrupted play is transient.
      if (error instanceof DOMException && error.name === "NotSupportedError") this.unavailable();
    });
  }
  async close() {
    this.element.pause();
    this.element.removeAttribute("src");
    if (this.src) URL.revokeObjectURL(this.src);
  }
}
