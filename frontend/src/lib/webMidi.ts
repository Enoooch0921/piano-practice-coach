export interface MidiDeviceInfo {
  id: string;
  name: string;
  manufacturer: string;
}

export interface WebMidiCallbacks {
  onNoteOn: (midi: number, velocity: number) => void;
  onNoteOff: (midi: number) => void;
  onPedalChange?: (down: boolean) => void;
  onDevicesChanged: (devices: MidiDeviceInfo[]) => void;
  onError?: (message: string) => void;
}

export class WebMidiController {
  private access: MIDIAccess | null = null;
  private callbacks: WebMidiCallbacks;

  constructor(callbacks: WebMidiCallbacks) {
    this.callbacks = callbacks;
  }

  public static isSupported(): boolean {
    return typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function";
  }

  public async connect(): Promise<MidiDeviceInfo[]> {
    if (!WebMidiController.isSupported()) {
      const msg = "此瀏覽器不支援 Web MIDI API（建議使用 Chrome / Edge 連接電鋼琴）。";
      this.callbacks.onError?.(msg);
      return [];
    }

    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      this.access.onstatechange = () => this.bindInputs();
      return this.bindInputs();
    } catch (err) {
      const msg = err instanceof Error ? `MIDI 連線失敗：${err.message}` : "MIDI 連線失敗";
      this.callbacks.onError?.(msg);
      return [];
    }
  }

  private bindInputs(): MidiDeviceInfo[] {
    if (!this.access) return [];
    const devices: MidiDeviceInfo[] = [];

    this.access.inputs.forEach((input) => {
      devices.push({
        id: input.id,
        name: input.name || "未命名 MIDI 裝置",
        manufacturer: input.manufacturer || "",
      });
      input.onmidimessage = (event: MIDIMessageEvent) => {
        if (!event.data || event.data.length < 3) return;
        const status = event.data[0] & 0xf0;
        const note = event.data[1];
        const velocity = event.data[2];

        if (status === 0x90 && velocity > 0) {
          this.callbacks.onNoteOn(note, velocity / 127);
        } else if (status === 0x80 || (status === 0x90 && velocity === 0)) {
          this.callbacks.onNoteOff(note);
        } else if (status === 0xb0 && note === 64) {
          // MIDI CC 64: Sustain / Damper Pedal (>= 64 pressed, < 64 released)
          this.callbacks.onPedalChange?.(velocity >= 64);
        }
      };
    });

    this.callbacks.onDevicesChanged(devices);
    return devices;
  }

  public disconnect(): void {
    if (!this.access) return;
    this.access.inputs.forEach((input) => {
      input.onmidimessage = null;
    });
    this.access.onstatechange = null;
    this.access = null;
  }
}
