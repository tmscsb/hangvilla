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
  private initialized = false;

  async init(): Promise<void> {
    if (this.initialized || !this.supported) return;
    this.initialized = true;
    try {
      this.access = await navigator.requestMIDIAccess();
      this.setupInputs();
      this.access.onstatechange = () => this.setupInputs();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      this.connected = false;
    }
  }

  private setupInputs(): void {
    if (!this.access) return;
    let name: string | null = null;
    for (const input of this.access.inputs.values()) {
      input.onmidimessage = (e) => this.handle(e);
      if (!name) name = input.name;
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
