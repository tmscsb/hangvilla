/**
 * One visit to "New score from a hum or a recording", without its looks: a hum or a file, the
 * question before a download, the waiting, and what was heard. The hearing itself is the package
 * melody-from-audio; nobody has to say what kind of sound it is, and nothing leaves the device.
 */
import {
  Hearing, HearingError, HumError, microphone, recordingOf,
  type Allow, type Failure, type Heard, type HumAlong, type HumFailure, type Humming, type Plan, type Progress,
} from 'melody-from-audio';
import { micContext, micSession } from './mic-sound';

export interface MelodyRecording {
  file: File;
  /** Taken with the microphone just now: it is nowhere else. */
  hummed: boolean;
}

/** What a session works with; a test puts its own in. */
export interface SessionParts {
  startHearing: (onProgress: (progress: Progress) => void) => Pick<Hearing, 'hear' | 'end'>;
  microphone: Pick<HumAlong, 'wake' | 'listen'>;
}

/** A hum stops by itself after this many seconds. */
export const LONGEST_HUM = 120;
const MOMENTS = 24;
const QUIET: readonly number[] = Array.from({ length: MOMENTS }, () => 0);

const browser = (): SessionParts => ({
  startHearing: onProgress => new Hearing(onProgress),
  microphone: microphone({ context: micContext, session: micSession }),
});

export class MelodySession {
  step = $state<'pick' | 'hum' | 'consent' | 'working' | 'result'>('pick');
  /** Kept when the work is called off or fails, so a hum is never lost to a download. */
  recording = $state.raw<MelodyRecording | null>(null);
  /** The download that is asked about. */
  plan = $state.raw<Plan | null>(null);
  /** Whether that is the further one, to take an accompaniment away; it can be done without. */
  further = $state(false);
  progress = $state.raw<Progress | null>(null);
  failure = $state<Failure | HumFailure | null>(null);
  /** How long the hum is so far, and how loud its last moments were (0–1, the newest last). */
  seconds = $state(0);
  levels = $state.raw(QUIET);
  heard = $state.raw<Heard | null>(null);

  private hearing: Pick<Hearing, 'hear' | 'end'> | null = null;
  private humming: Humming | null = null;
  private answer: ((yes: boolean) => void) | null = null;
  private askingForMic = false;
  /** Counts the runs, so that an answer to one that was called off is dropped. */
  private run = 0;

  constructor(private readonly parts: SessionParts = browser()) {}

  /** Whether closing would lose what cannot be had again at once: a hum, or a long wait. */
  get precious(): boolean {
    return this.step !== 'pick' || !!this.heard || !!this.recording?.hummed;
  }

  pickFile(file: File): void {
    this.cancel();
    this.recording = { file, hummed: false };
  }

  /** Call it in the tap itself: browsers start sound only from one. */
  async hum(): Promise<void> {
    if (this.askingForMic) return;
    this.parts.microphone.wake();
    this.cancel();
    const run = this.run;
    this.seconds = 0;
    this.levels = QUIET;
    this.askingForMic = true;
    try {
      const humming = await this.parts.microphone.listen(
        seconds => {
          if (run !== this.run) return;
          this.seconds = seconds;
          if (seconds >= LONGEST_HUM) this.stopHumming();
        },
        level => { if (run === this.run) this.levels = [...this.levels.slice(1), level]; },
      ).finally(() => { this.askingForMic = false; });
      if (run !== this.run) return humming.cancel();
      this.humming = humming;
      this.step = 'hum';
      const take = await humming.taken;
      if (run !== this.run) return;
      this.humming = null;
      this.recording = { file: recordingOf(take).file, hummed: true };
      await this.hear();
    } catch (error) {
      this.fail(run, error);
    }
  }

  stopHumming(): void {
    this.humming?.stop();
  }

  async hear(part: { from: number; to: number | null } = { from: 0, to: null }): Promise<void> {
    if (!this.recording) return;
    this.stop();
    const run = this.run;
    this.heard = null;
    this.failure = null;
    this.progress = { step: 'starting' };
    this.step = 'working';
    this.hearing = this.parts.startHearing(progress => {
      if (run !== this.run) return;
      this.progress = progress;
      this.step = 'working';
    });
    try {
      const heard = await this.hearing.hear({ file: this.recording.file, ...part }, this.ask);
      if (run !== this.run) return;
      this.stop();
      this.heard = heard;
      this.step = heard ? 'result' : 'pick';
    } catch (error) {
      this.fail(run, error);
    }
  }

  private readonly ask: Allow = (plan, { wanted, failed }) => {
    this.plan = plan;
    this.further = wanted === 'accompaniment';
    this.failure = failed ?? null;
    this.step = 'consent';
    return new Promise(resolve => { this.answer = resolve; });
  };

  private reply(yes: boolean): void {
    if (!this.answer) return;
    this.answer(yes);
    this.answer = null;
    this.failure = null;
    this.progress = { step: 'starting' };
    this.step = 'working';
  }

  /** The click that lets the files in `plan` be downloaded. */
  allow(): void { this.reply(true); }
  goWithout(): void { this.reply(false); }

  private fail(run: number, error: unknown): void {
    if (run !== this.run) return;
    this.stop();
    if (!(error instanceof HearingError || error instanceof HumError)) console.error(error);
    this.failure = error instanceof HearingError || error instanceof HumError ? error.failure : 'failed';
    this.step = 'pick';
  }

  /** Ends whatever runs: the microphone, the models, a question nobody has answered. */
  private stop(): void {
    this.run++;
    this.humming?.cancel();
    this.humming = null;
    this.hearing?.end();
    this.hearing = null;
    this.answer = null;
  }

  /** From the tune to the start and back: it need not be heard again. */
  back(): void { if (this.step === 'result') this.step = 'pick'; }
  forward(): void {
    if (this.step !== 'pick' || !this.heard) return;
    this.failure = null;
    this.step = 'result';
  }

  /** Back to the start; the recording stays. */
  cancel(): void {
    this.stop();
    this.heard = null;
    this.failure = null;
    this.step = 'pick';
  }

  /** The dialog is closed: nothing goes on, nothing is kept. */
  end(): void {
    this.cancel();
    this.recording = null;
  }
}
