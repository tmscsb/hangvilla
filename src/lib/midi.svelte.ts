import { readChoice, writePref } from '$lib/prefs';

type NoteOnCb = (midi: number, velocity: number) => void;
type NoteOffCb = (midi: number) => void;

class MidiManager {
  supported = $state(typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator);
  connected = $state(false);
  deviceName = $state<string | null>(null);
  error = $state<string | null>(null);

  private noteOnCbs = new Set<NoteOnCb>();
  private noteOffCbs = new Set<NoteOffCb>();
  private access: MIDIAccess | null = null;
  private asking = false;

  /**
   * Whether a MIDI keyboard is listened to. Off until asked for: the browser's
   * permission question appears only for someone who turned this on.
   */
  enabled = $state(readChoice('midi', ['on', 'off'] as const, 'off') === 'on');

  /** Start listening if MIDI was turned on earlier on this device. */
  async init(): Promise<void> {
    if (this.enabled) await this.connect();
  }

  async setEnabled(on: boolean): Promise<void> {
    this.enabled = on;
    writePref('midi', on ? 'on' : 'off');
    if (on) await this.connect();
    else this.setupInputs();
  }

  private async connect(): Promise<void> {
    if (!this.supported || this.asking) return;
    if (this.access) return this.setupInputs();
    this.asking = true;
    this.error = null;
    try {
      this.access = await navigator.requestMIDIAccess();
      this.access.onstatechange = () => this.setupInputs();
      this.setupInputs();
    } catch (e) {
      // Refused or unavailable: off again, so the next press asks anew.
      this.error = e instanceof Error ? e.message : String(e);
      this.connected = false;
      this.enabled = false;
      writePref('midi', 'off');
    } finally {
      this.asking = false;
    }
  }

  private setupInputs(): void {
    if (!this.access) return;
    let name: string | null = null;
    for (const input of this.access.inputs.values()) {
      input.onmidimessage = this.enabled ? (e) => this.handle(e) : null;
      if (this.enabled && !name) name = input.name;
    }
    this.deviceName = name;
    this.connected = name !== null;
  }

  private handle(e: MIDIMessageEvent): void {
    const data = e.data;
    if (!data || data.length < 3) return;
    const [status, note, velocity] = Array.from(data);
    const type = status & 0xf0;
    if (type === 0x90 && velocity > 0) {
      this.noteOnCbs.forEach(cb => cb(note, velocity));
    } else if (type === 0x80 || (type === 0x90 && velocity === 0)) {
      this.noteOffCbs.forEach(cb => cb(note));
    }
  }

  onNoteOn(cb: NoteOnCb): () => void {
    this.noteOnCbs.add(cb);
    return () => this.noteOnCbs.delete(cb);
  }

  onNoteOff(cb: NoteOffCb): () => void {
    this.noteOffCbs.add(cb);
    return () => this.noteOffCbs.delete(cb);
  }
}

export const midi = new MidiManager();
