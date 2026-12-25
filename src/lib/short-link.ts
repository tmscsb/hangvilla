/**
 * Short share links. A share link carries the whole score in its address, too long for some
 * messages; a free link shortener (TinyURL, or da.gd when that fails) keeps that address
 * under a short one. The request goes through the site's own `/api/short`
 * (functions/api/short.ts), as TinyURL does not answer pages of other sites.
 */

/** Long enough for a slow phone, short enough that the phone still lets us open its share sheet. */
const WAIT_MS = 4500;

export const isShortLink = (text: string) => /^https:\/\/(tinyurl\.com|da\.gd)\/[\w-]+$/.test(text.trim());

/** The short link for a share link, or null when there is none to be had (offline, service down). */
export async function shortLink(url: string, request: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await request('/api/short', { method: 'POST', body: url, signal: AbortSignal.timeout(WAIT_MS) });
    const text = response.ok ? (await response.text()).trim() : '';
    return isShortLink(text) ? text : null;
  } catch {
    return null;
  }
}
