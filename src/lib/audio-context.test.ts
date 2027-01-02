import { beforeEach, expect, test } from 'bun:test';

/** A phone's sound: contexts that start only when allowed, and whose clock may stand still. */
const phone = { made: 0, closed: 0, allowed: true, clockStands: 0, session: { type: 'auto' }, sessionAtResume: '' };

class PhoneContext {
  state = 'suspended';
  private readonly at = Date.now();
  private readonly stands = phone.clockStands-- > 0;
  destination = {};
  constructor() { phone.made++; }
  get currentTime() { return this.state === 'running' && !this.stands ? (Date.now() - this.at) / 1000 : 0; }
  async resume() {
    phone.sessionAtResume = phone.session.type;
    if (phone.allowed) this.state = 'running';
  }
  async close() { phone.closed++; this.state = 'closed'; }
  createBuffer() { return {}; }
  createBufferSource() { return { connect() {}, start() {} }; }
}

let sound: typeof import('./audio-context');
beforeEach(async () => {
  Object.assign(phone, { made: 0, closed: 0, allowed: true, clockStands: 0, session: { type: 'auto' } });
  Object.assign(globalThis, { AudioContext: PhoneContext });
  Object.defineProperty(navigator, 'audioSession', { value: phone.session, configurable: true });
  sound = await import(`./audio-context?${Math.random()}`);
});

test('an iPhone is told that music plays before the sound starts: its silent switch would mute it', async () => {
  expect(await sound.runningContext()).not.toBeNull();
  expect(phone.sessionAtResume).toBe('playback');
});

test('a context that says it runs while its clock stands still is replaced', async () => {
  phone.clockStands = 1;
  const context = await sound.runningContext();
  expect(context!.currentTime).toBeGreaterThan(0);
  expect(phone).toMatchObject({ made: 2, closed: 1 });
});

test('no sound at all is an answer, not an endless wait; the next tap tries again', async () => {
  phone.allowed = false;
  expect(await sound.runningContext()).toBeNull();
  phone.allowed = true;
  expect(await sound.runningContext()).not.toBeNull();
});
