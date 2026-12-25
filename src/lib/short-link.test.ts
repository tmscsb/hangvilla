import { afterEach, describe, expect, test } from 'bun:test';
import { onRequestPost } from '../../functions/api/short';
import { SONGS } from './fixtures/songs';
import { importScore, linkIdentity, sheetFromLink } from './interchange';
import { linkCodeOf } from './sheet-url';
import { shortLink } from './short-link';

const SITE = 'https://hangvilla.pages.dev';
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const ask = (body: string) => onRequestPost({ request: new Request(`${SITE}/api/short`, { method: 'POST', body }) });
const answering = (answers: Record<string, Response | Error>) => {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    const answer = answers[new URL(url).hostname];
    if (answer instanceof Error) throw answer;
    return answer;
  }) as unknown as typeof fetch;
  return asked;
};

describe('share links', () => {
  for (const [name, code] of Object.entries(SONGS)) {
    test(`${name}: a third as long at most, and the same score`, () => {
      const sheet = sheetFromLink(code)!;
      const short = linkCodeOf(sheet);
      expect(short.length).toBeLessThan(code.length / 3);
      expect(linkIdentity(sheetFromLink(`${SITE}/?s=${short}`)!)).toBe(linkIdentity(sheet));
    });
  }

  test('a damaged link is refused, not opened wrong', () => {
    expect(sheetFromLink(linkCodeOf(sheetFromLink(SONGS.csendes)!).slice(0, 200))).toBeNull();
  });
});

describe('/api/short', () => {
  test('asks TinyURL for the whole link', async () => {
    const asked = answering({ 'tinyurl.com': new Response('https://tinyurl.com/abc123') });
    const response = await ask(`${SITE}/?s=DQabc_-`);
    expect(await response.text()).toBe('https://tinyurl.com/abc123');
    expect(new URL(asked[0]).searchParams.get('url')).toBe(`${SITE}/?s=DQabc_-`);
  });

  test('asks the other service when TinyURL fails', async () => {
    answering({ 'tinyurl.com': new Error('down'), 'da.gd': new Response('https://da.gd/xyz\n') });
    expect(await (await ask(`${SITE}/?s=abc`)).text()).toBe('https://da.gd/xyz');
    answering({ 'tinyurl.com': new Response('Error', { status: 429 }), 'da.gd': new Response('<html>') });
    expect((await ask(`${SITE}/?s=abc`)).status).toBe(502);
  });

  test('shortens only share links of this site', async () => {
    const asked = answering({});
    for (const link of ['https://example.com/?s=abc', `${SITE}/other?s=abc`, `${SITE}/`, 'nonsense', `${SITE}/?s=${'a'.repeat(20000)}`]) {
      expect((await ask(link)).status).toBe(400);
    }
    expect(asked).toEqual([]);
  });
});

describe('shortLink', () => {
  const with_ = (response: () => Response) => shortLink(`${SITE}/?s=a`, (async () => response()) as unknown as typeof fetch);
  test('null whenever there is no short link, so the full one is used', async () => {
    expect(await with_(() => new Response('https://tinyurl.com/abc'))).toBe('https://tinyurl.com/abc');
    expect(await with_(() => new Response('no', { status: 502 }))).toBeNull();
    expect(await with_(() => new Response('<!doctype html>'))).toBeNull();
    expect(await with_(() => { throw new Error('offline'); })).toBeNull();
  });
  test('pasted into Import, it says what to do', () => {
    expect(importScore('https://tinyurl.com/abc123')).toEqual({ ok: false, error: 'Open this short link in the browser: it opens the score here' });
  });
});
