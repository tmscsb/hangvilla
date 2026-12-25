/**
 * POST /api/short: a share link of this site in, a short link out (a Cloudflare Pages
 * Function; see src/lib/short-link.ts). Only this site's own share links are shortened, so
 * the address cannot be used to disguise links to anywhere else. Nothing is stored here.
 */
const MAX_LENGTH = 14_000;
const WAIT_MS = 2000;

const SERVICES = [
  { ask: 'https://tinyurl.com/api-create.php?url=', answer: /^https:\/\/tinyurl\.com\/[\w-]+$/ },
  { ask: 'https://da.gd/s?url=', answer: /^https:\/\/da\.gd\/[\w-]+$/ },
];

const plain = (text: string, status: number) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

function shareLink(text: string, site: string): string | null {
  try {
    const url = new URL(text);
    const code = url.searchParams.get('s') ?? '';
    return url.origin === site && url.pathname === '/' && /^[\w-]+$/.test(code) ? `${site}/?s=${code}` : null;
  } catch {
    return null;
  }
}

export async function onRequestPost({ request }: { request: Request }): Promise<Response> {
  const text = await request.text();
  const link = text.length <= MAX_LENGTH ? shareLink(text, new URL(request.url).origin) : null;
  if (!link) return plain('Not a share link of this site', 400);
  for (const { ask, answer } of SERVICES) {
    try {
      const response = await fetch(ask + encodeURIComponent(link), { signal: AbortSignal.timeout(WAIT_MS) });
      const short = response.ok ? (await response.text()).trim() : '';
      if (answer.test(short)) return plain(short, 200);
    } catch { /* the next service */ }
  }
  return plain('No link shortener answered', 502);
}
