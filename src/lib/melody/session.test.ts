import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { HearingError, HumError, type Allow, type Heard, type Humming, type Plan, type Progress, type Recording, type Take } from 'melody-from-audio';
import type { MelodySession as Session } from './session.svelte';

// Outside Svelte's compiler the runes are plain values, which is all these tests need.
let MelodySession: typeof Session;
let LONGEST_HUM: number;
beforeAll(async () => {
  const plain = <T>(value?: T) => value;
  Object.assign(globalThis, { $state: Object.assign(plain, { raw: plain }), $derived: Object.assign(plain, { by: <T>(fn: () => T) => fn() }) });
  ({ MelodySession, LONGEST_HUM } = await import('./session.svelte'));
});

const HEARD: Heard = { notes: [{ pitch: 60, start: 0, end: 1 }], tempo: 100, meter: null, beats: null };
const PLAN: Plan = { downloads: [{ name: 'swiftF0', bytes: 132_000, urls: ['https://models.example/f0'], sources: ['models.example'] }], gpu: true, light: false };
const FILE = new File(['sound'], 'Evening.mp3');
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

/** A Hearing and a microphone that wait to be told what happens; all that was asked of them is kept. */
function setUp() {
  const runs: Array<{ recording: Recording; allow: Allow; progress: (progress: Progress) => void; answer: (heard: Heard | null) => void; fail: (error: unknown) => void; ended: boolean }> = [];
  const mic = { woken: 0, asked: 0, cancelled: 0, stopped: 0, seconds: (_: number) => {}, level: (_: number) => {}, take: (_: Take) => {}, refuse: null as unknown };
  const session = new MelodySession({
    startHearing: progress => {
      let run: (typeof runs)[number];
      return {
        hear: (recording, allow) => new Promise((resolve, reject) => {
          run = { recording, allow, progress, answer: resolve, fail: reject, ended: false };
          runs.push(run);
          progress({ step: 'reading' });
        }),
        end: () => { if (run) run.ended = true; },
      };
    },
    microphone: {
      wake: () => { mic.woken++; },
      listen: async (onSeconds, onLevel): Promise<Humming> => {
        mic.asked++;
        if (mic.refuse) throw mic.refuse;
        mic.seconds = onSeconds;
        mic.level = onLevel;
        const rate = 100;
        let done!: (take: Take) => void;
        const taken = new Promise<Take>(resolve => { done = resolve; });
        mic.take = done;
        return { taken, stop: () => { mic.stopped++; done({ audio: new Float32Array(rate * 5), rate }); }, cancel: () => { mic.cancelled++; } };
      },
    },
  });
  return { session, runs, mic };
}

describe('a recording from a file', () => {
  test('is heard, the part of it that was asked for', async () => {
    const { session, runs } = setUp();
    session.pickFile(FILE);
    expect(session.step).toBe('pick');
    void session.hear({ from: 10, to: 30 });
    expect(session.step).toBe('working');
    expect(runs[0].recording).toEqual({ file: FILE, from: 10, to: 30 });
    runs[0].progress({ step: 'following', done: 0.4 });
    expect(session.progress).toEqual({ step: 'following', done: 0.4 });
    runs[0].answer(HEARD);
    await settled();
    expect(session.step).toBe('result');
    expect(session.heard).toBe(HEARD);
    expect(runs[0].ended).toBe(true); // the models are let go
  });

  test('downloads nothing before a yes, and goes on after it', async () => {
    const { session, runs } = setUp();
    session.pickFile(FILE);
    void session.hear();
    let answer: boolean | undefined;
    void runs[0].allow(PLAN, { wanted: 'melody' }).then(yes => { answer = yes; });
    await settled();
    expect(session.step).toBe('consent');
    expect(session.plan).toBe(PLAN);
    expect(session.further).toBe(false);
    expect(answer).toBeUndefined();
    session.allow();
    await settled();
    expect(answer).toBe(true);
    expect(session.step).toBe('working');
  });

  test('a no to the further download goes on without it', async () => {
    const { session, runs } = setUp();
    session.pickFile(FILE);
    void session.hear();
    let answer: boolean | undefined;
    void runs[0].allow(PLAN, { wanted: 'accompaniment', failed: 'download' }).then(yes => { answer = yes; });
    await settled();
    expect(session.further).toBe(true);
    expect(session.failure).toBe('download');
    session.goWithout();
    await settled();
    expect(answer).toBe(false);
    expect(session.step).toBe('working');
    expect(session.failure).toBeNull();
  });

  test('cancelling ends the work; what it still says changes nothing', async () => {
    const { session, runs } = setUp();
    session.pickFile(FILE);
    void session.hear();
    session.cancel();
    expect(session.step).toBe('pick');
    expect(runs[0].ended).toBe(true);
    runs[0].progress({ step: 'beats', done: 1 });
    expect(session.step).toBe('pick');
    void session.hear();
    runs[0].answer(HEARD);
    await settled();
    expect(session.step).toBe('working');
    expect(session.heard).toBeNull();
  });

  test('a failure is named, and the same recording can be tried again', async () => {
    const { session, runs } = setUp();
    session.pickFile(FILE);
    void session.hear();
    runs[0].fail(new HearingError('download'));
    await settled();
    expect(session).toMatchObject({ step: 'pick', failure: 'download' });
    expect(session.recording).toMatchObject({ file: FILE, hummed: false });
    void session.hear();
    expect(session.failure).toBeNull();
    const logged = spyOn(console, 'error').mockImplementation(() => {});
    runs[1].fail(new Error('surprise'));
    await settled();
    expect(session.failure).toBe('failed');
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });
});

describe('a hum taken now', () => {
  test('is heard as soon as it is done', async () => {
    const { session, runs, mic } = setUp();
    void session.hum();
    expect(mic.woken).toBe(1); // in the tap itself
    await settled();
    expect(session.step).toBe('hum');
    mic.seconds(4);
    mic.level(0.5);
    expect(session.seconds).toBe(4);
    expect(session.levels.at(-1)).toBe(0.5);
    session.stopHumming();
    await settled();
    expect(session.step).toBe('working');
    expect(runs[0].recording).toMatchObject({ from: 0, to: null });
    expect(session.recording?.hummed).toBe(true);
  });

  test('is kept when its download is called off or fails', async () => {
    const { session, runs } = setUp();
    void session.hum();
    await settled();
    session.stopHumming();
    await settled();
    void runs[0].allow(PLAN, { wanted: 'melody' });
    await settled();
    session.cancel();
    expect(session.step).toBe('pick');
    const kept = session.recording;
    expect(kept?.hummed).toBe(true);
    void session.hear();
    expect(runs[1].recording.file).toBe(kept!.file);
  });

  test('stops by itself, and a second tap asks for no second microphone', async () => {
    const { session, mic } = setUp();
    void session.hum();
    void session.hum();
    await settled();
    expect(mic.asked).toBe(1);
    mic.seconds(LONGEST_HUM);
    expect(mic.stopped).toBe(1);
  });

  test('a refused microphone and a hum that is too short are said', async () => {
    const { session, mic } = setUp();
    mic.refuse = new HumError('denied');
    await session.hum();
    expect(session).toMatchObject({ step: 'pick', failure: 'denied' });
    mic.refuse = null;
    void session.hum();
    await settled();
    mic.take({ audio: new Float32Array(10), rate: 100 });
    await settled();
    expect(session).toMatchObject({ step: 'pick', failure: 'short' });
  });

  test('closing lets the microphone go, also when the browser is still asking for it', async () => {
    const { session, mic } = setUp();
    void session.hum();
    session.end();
    await settled();
    expect(mic.cancelled).toBe(1);
    expect(session.step).toBe('pick');
    void session.hum();
    await settled();
    session.end();
    expect(mic.cancelled).toBe(2);
    expect(session.recording).toBeNull();
  });

  test('what cannot be had again is not thrown away by accident', async () => {
    const { session, runs } = setUp();
    expect(session.precious).toBe(false);
    session.pickFile(FILE);
    expect(session.precious).toBe(false); // the file is still on the device
    void session.hear();
    expect(session.precious).toBe(true);
    runs[0].answer(HEARD);
    await settled();
    expect(session.precious).toBe(true);
    session.pickFile(FILE);
    expect(session.precious).toBe(false);
    void session.hum();
    await settled();
    expect(session.precious).toBe(true);
    session.stopHumming();
    await settled();
    session.cancel();
    expect(session).toMatchObject({ step: 'pick', precious: true });
  });

  test('going back from the tune keeps it, until something else is heard', async () => {
    const { session, runs } = setUp();
    session.pickFile(FILE);
    void session.hear();
    runs[0].answer(HEARD);
    await settled();
    session.back();
    expect(session).toMatchObject({ step: 'pick', heard: HEARD });
    session.forward();
    expect(session.step).toBe('result');
    session.back();
    session.pickFile(new File(['other'], 'Morning.mp3'));
    session.forward();
    expect(session).toMatchObject({ step: 'pick', heard: null });
  });
});
