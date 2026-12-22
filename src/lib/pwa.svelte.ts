/**
 * The installed-app side of Hangvilla: the service worker that makes it work offline
 * (pwa/sw.js), updating to a new version, the "Install" prompt, and files handed over
 * by the system (shared from another app, or opened with Hangvilla).
 */
const SHARED_CACHE = 'hangvilla-shared-v1';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

class Pwa {
  /** A newer version has been downloaded and is waiting to take over. */
  updateReady = $state(false);
  /** The browser offers to install Hangvilla as an app. */
  canInstall = $state(false);
  /** Running as an installed app (no browser bars). */
  installed = $state(false);
  online = $state(true);

  /**
   * Set by the app: true while a reload would interrupt (music playing, a dialog at work,
   * words being typed). A new version then waits for a pause.
   */
  busy: () => boolean = () => false;

  private waiting: ServiceWorker | null = null;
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
    try {
      const registration = await navigator.serviceWorker.register('/sw.js');
      const watch = (worker: ServiceWorker | null) => {
        if (!worker) return;
        const ready = () => {
          // The very first install has nothing to replace: no "update" to announce.
          if (worker.state === 'installed' && navigator.serviceWorker.controller) {
            this.waiting = worker;
            this.updateReady = true;
            this.applyWhenQuiet();
          }
        };
        ready();
        worker.addEventListener('statechange', ready);
      };
      watch(registration.waiting);
      registration.addEventListener('updatefound', () => watch(registration.installing));
      // A long-open app (a phone's home-screen app is rarely "reloaded") still finds updates.
      const check = () => { if (document.visibilityState === 'visible') void registration.update().catch(() => {}); };
      document.addEventListener('visibilitychange', check);
      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading || !this.updateReady) return;
        reloading = true;
        window.location.reload();
      });
    } catch (error) {
      console.warn('Offline use is not available', error);
    }
  }

  /**
   * A new version switches on by itself: at once when the app was just opened or is in
   * the background, otherwise at the first pause, so nobody is interrupted mid-work.
   * The page saves as it closes (App.svelte), so the reload loses nothing.
   */
  private applyWhenQuiet(): void {
    if (this.lastInput) return; // already waiting for a pause
    this.lastInput = 1;
    const touched = () => { this.lastInput = Date.now(); };
    window.addEventListener('pointerdown', touched, true);
    window.addEventListener('keydown', touched, true);
    const QUIET_MS = 12_000;
    const attempt = () => {
      const quiet = document.visibilityState === 'hidden' || (!this.busy() && Date.now() - this.lastInput > QUIET_MS);
      if (quiet) this.applyUpdate();
      else setTimeout(attempt, 2000);
    };
    // Untouched since it opened: nothing to interrupt.
    if (!navigator.userActivation?.hasBeenActive && !this.busy()) this.applyUpdate();
    else {
      touched();
      attempt();
    }
  }

  /** Switch to the downloaded version (reloads the page). */
  applyUpdate(): void {
    if (this.waiting) this.waiting.postMessage('skip-waiting');
    else window.location.reload();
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
