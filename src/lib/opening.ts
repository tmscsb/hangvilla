/**
 * Opening the app in its newest version: the screen in index.html stays until the server has said
 * whether there is a new one and, if so, until it has loaded and the page starts again as it.
 * Without a connection, or with a very slow one, the version on the device opens.
 */

/** How long the server may take to say whether there is a new version. */
const ASK_MS = 4000;
/** How long a new version may load before the user is offered the one on the device. */
const PATIENCE_MS = 8000;
/** Away this long, coming back counts as opening the app. */
export const RETURNED_MS = 30_000;
/** Just updated: not asked again, so no fault can make the page load forever. */
const JUST_UPDATED_KEY = 'hangvilla-updated';
const JUST_UPDATED_MS = 20_000;

const wait = (ms: number) => new Promise<null>(resolve => setTimeout(() => resolve(null), ms));

function justUpdated(): boolean {
  try { return Date.now() - Number(sessionStorage.getItem(JUST_UPDATED_KEY)) < JUST_UPDATED_MS; } catch { return true; }
}

function show(text: string): void {
  const screen = document.getElementById('opening')!;
  screen.hidden = false;
  screen.querySelector('p')!.textContent = text;
}

export function hideOpening(): void {
  const screen = document.getElementById('opening')!;
  screen.hidden = true;
  screen.querySelector('button')!.hidden = true;
}

/** Until the worker has all its files; false if it failed. */
function installed(worker: ServiceWorker): Promise<boolean> {
  return new Promise(resolve => {
    const look = () => {
      if (worker.state === 'redundant') resolve(false);
      else if (worker.state !== 'installing') resolve(true);
    };
    worker.addEventListener('statechange', look);
    look();
  });
}

/** The user would rather go on with the version on the device. Offered only after a while. */
async function impatient(): Promise<false> {
  await wait(PATIENCE_MS);
  const button = document.querySelector<HTMLButtonElement>('#opening button')!;
  button.hidden = false;
  return new Promise(resolve => button.addEventListener('click', () => resolve(false), { once: true }));
}

/**
 * Settles when the version that runs may open. With a new one it does not settle: the page loads
 * again. `returning`: the app is on screen already; it is covered only once there is a new version,
 * and left alone when something has started in the meantime.
 */
export async function newestVersion(returning?: { busy: () => boolean; beforeReload: () => void }): Promise<void> {
  // The first visit has nothing to replace: what has just been loaded is the newest.
  if (!import.meta.env.PROD || !navigator.serviceWorker?.controller || justUpdated()) return;
  let registration: ServiceWorkerRegistration | null | undefined;
  try {
    registration = await Promise.race([navigator.serviceWorker.getRegistration(), wait(ASK_MS)]);
    if (registration && navigator.onLine) await Promise.race([registration.update(), wait(ASK_MS)]);
  } catch { /* no connection: a version that came earlier may still be waiting */ }
  const worker = registration?.installing ?? registration?.waiting;
  if (!worker || returning?.busy()) return;

  show('Getting the new version…');
  if (!(await Promise.race([installed(worker), impatient()]))) {
    if (returning) hideOpening();
    return;
  }
  const replaced = new Promise<true>(resolve => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(true), { once: true }));
  worker.postMessage('skip-waiting');
  if (!(await Promise.race([replaced, impatient()]))) {
    if (returning) hideOpening();
    return;
  }
  try { sessionStorage.setItem(JUST_UPDATED_KEY, String(Date.now())); } catch { /* then it is asked once more */ }
  returning?.beforeReload();
  window.location.reload();
  await new Promise(() => {});
}
