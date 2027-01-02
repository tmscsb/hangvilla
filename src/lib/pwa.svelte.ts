/**
 * The installed-app side of Hangvilla: the service worker that makes it work offline
 * (pwa/sw.js), updating to a new version, the "Install" prompt, and files handed over
 * by the system (shared from another app, or opened with Hangvilla).
 */
import { RETURNED_MS, newestVersion } from './opening';

const SHARED_CACHE = 'hangvilla-shared-v1';
/** How often an app left open looks for a new version. */
const CHECK_EVERY_MS = 5 * 60_000;
/** How long without a touch or key counts as a pause. */
const QUIET_MS = 12_000;
const SCROLL_KEY = 'hangvilla-update-scroll';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

class Pwa {
  /** The browser offers to install Hangvilla as an app. */
  canInstall = $state(false);
  /** Running as an installed app (no browser bars). */
  installed = $state(false);
  online = $state(true);

  /**
   * Set by the app: true while a reload would interrupt (music playing, a dialog at work,
   * words being typed). A new version then waits until it is over.
   */
  busy: () => boolean = () => false;

  private registration: ServiceWorkerRegistration | null = null;
  /** The new version has taken over (perhaps from another tab): this page is the old one. */
  private outdated = false;
  private switching = false;
  private lastInput = 0;
  private installEvent: InstallPromptEvent | null = null;

  start(): void {
    if (typeof window === 'undefined') return;
    this.online = navigator.onLine;
    window.addEventListener('online', () => { this.online = true; });
    window.addEventListener('offline', () => { this.online = false; });
    this.installed = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
    window.addEventListener('beforeinstallprompt', event => {
      event.preventDefault();
      this.installEvent = event as InstallPromptEvent;
      this.canInstall = true;
    });
    window.addEventListener('appinstalled', () => {
      this.installEvent = null;
      this.canInstall = false;
      this.installed = true;
    });
    if (import.meta.env.PROD && 'serviceWorker' in navigator) void this.register();
  }

  private async register(): Promise<void> {
    this.lastInput = Date.now(); // the newest version has just been asked for
    const touched = () => { this.lastInput = Date.now(); };
    for (const type of ['pointerdown', 'keydown', 'wheel', 'touchmove']) window.addEventListener(type, touched, { capture: true, passive: true });
    try {
      // The very first install has nothing to replace: it takes over without a reload.
      let controlled = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (controlled) {
          this.outdated = true;
          this.switchWhenQuiet();
        }
        controlled = true;
      });
      const registration = await navigator.serviceWorker.register('/sw.js');
      this.registration = registration;
      const watch = (worker: ServiceWorker | null) => {
        const ready = () => { if (worker?.state === 'installed' && navigator.serviceWorker.controller) this.switchWhenQuiet(); };
        ready();
        worker?.addEventListener('statechange', ready);
      };
      watch(registration.waiting);
      watch(registration.installing); // found before this page was listening
      registration.addEventListener('updatefound', () => watch(registration.installing));
      // The browser itself only looks when the app is opened, and an app can stay open for days.
      const check = () => { if (document.visibilityState === 'visible') void registration.update().catch(() => {}); };
      // A phone brings the app back from the background without loading it: that is opening it too.
      let leftAt = 0;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') leftAt = Date.now();
        else if (Date.now() - leftAt > RETURNED_MS && !this.busy()) void newestVersion({ busy: () => this.busy(), beforeReload: rememberScroll });
        else check();
      });
      window.addEventListener('focus', check);
      window.addEventListener('online', check);
      setInterval(check, CHECK_EVERY_MS);
    } catch (error) {
      console.warn('Offline use is not available', error);
    }
  }

  /**
   * As the app opens a new version comes first (opening.ts). One that appears later switches on
   * by itself, without a word: at once in the background, otherwise at the first pause, so nobody is interrupted
   * mid-work. The page saves as it closes (App.svelte), so the reload loses nothing written.
   */
  private switchWhenQuiet(): void {
    if (this.switching) return; // already waiting for a pause
    this.switching = true;
    const attempt = () => {
      const quiet = !this.busy() && (document.visibilityState === 'hidden' || Date.now() - this.lastInput > QUIET_MS);
      if (!quiet) {
        setTimeout(attempt, 2000);
        return;
      }
      this.switching = false;
      if (this.outdated) {
        rememberScroll();
        window.location.reload();
      }
      else this.registration?.waiting?.postMessage('skip-waiting'); // then: controllerchange
    };
    attempt();
  }

  async install(): Promise<boolean> {
    const event = this.installEvent;
    if (!event) return false;
    await event.prompt();
    const { outcome } = await event.userChoice;
    this.installEvent = null;
    this.canInstall = false;
    return outcome === 'accepted';
  }
}

export const pwa = new Pwa();

/** To reload where the reader was: the score scrolls in its own area, which browsers do not restore. */
function rememberScroll(): void {
  const scroller = document.querySelector('[data-score-scroll]');
  try {
    if (scroller) sessionStorage.setItem(SCROLL_KEY, JSON.stringify([scroller.scrollLeft, scroller.scrollTop]));
  } catch { /* no storage: the page opens at its top */ }
}

/** After an update's reload: scroll back once the score is drawn tall enough, unless the reader moves first. */
export function restoreScroll(scroller: HTMLElement): void {
  let place: [number, number];
  try {
    const kept = sessionStorage.getItem(SCROLL_KEY);
    if (!kept) return;
    sessionStorage.removeItem(SCROLL_KEY);
    place = JSON.parse(kept);
  } catch {
    return;
  }
  const [left, top] = place;
  let frames = 600; // about ten seconds on screen: in the background nothing is drawn, and nothing counted
  const stop = new AbortController();
  for (const type of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(type, () => stop.abort(), { capture: true, passive: true, signal: stop.signal });
  const attempt = () => {
    if (stop.signal.aborted) return;
    scroller.scrollTo({ left, top, behavior: 'instant' });
    if (Math.abs(scroller.scrollTop - top) <= 1 || --frames <= 0) stop.abort();
    else requestAnimationFrame(attempt);
  };
  attempt();
}

/** Photos or PDFs shared to Hangvilla from another app (parked by the service worker). */
export async function takeSharedFiles(): Promise<File[]> {
  if (typeof caches === 'undefined') return [];
  try {
    const cache = await caches.open(SHARED_CACHE);
    const files: File[] = [];
    for (const request of await cache.keys()) {
      const response = await cache.match(request);
      if (response) {
        const name = decodeURIComponent(response.headers.get('X-File-Name') ?? 'page');
        files.push(new File([await response.blob()], name, { type: response.headers.get('Content-Type') ?? '' }));
      }
      await cache.delete(request);
    }
    return files;
  } catch {
    return [];
  }
}

/** Files opened with Hangvilla from the system's file manager (installed app only). */
export function onFilesOpened(handle: (files: File[]) => void): void {
  const queue = (window as { launchQueue?: { setConsumer(consumer: (params: { files?: Array<{ getFile(): Promise<File> }> }) => void): void } }).launchQueue;
  queue?.setConsumer(async params => {
    const files = await Promise.all((params.files ?? []).map(file => file.getFile()));
    if (files.length) handle(files);
  });
}
