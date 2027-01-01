<script lang="ts">
  /**
   * "New score from a photo": pick or take pictures of the pages, the note reader
   * (src/lib/omr) reads them on this device, and the score opens for checking.
   */
  import { untrack } from 'svelte';
  import { app } from '$lib/state.svelte';
  import { choirOnTwoStaves, voicesOnSharedStaves } from '$lib/editor';
  import { KEY_SIGNATURES, TIME_SIGNATURES, timeSignatureFromKey, timeSignatureKey, timeSignatureLabel } from '$lib/music';
  import { layoutVoices, type DetectLayout } from '$lib/page-detect';
  import { pageTextToSheet } from '$lib/score-text';
  import { AI_PAGE_GUIDE, APP_ADDRESS } from '$lib/assistant-guide';
  import { importSourceFile, rotatePageBlob } from '$lib/source-import';
  import { createTraceProject } from '$lib/trace-project';
  import { traceStorage } from '$lib/trace-storage';
  import { readingCheck, toReadingCheck } from '$lib/reading-check.svelte';
  import { ReadingCancelled, readPagePicture, readerDownloadSize, warmUpReader, type OmrProgress, type ReadPage } from '$lib/omr/client';
  import { buildScoreReading } from '$lib/omr/score-from-pages';
  import X from '@lucide/svelte/icons/x';
  import Camera from '@lucide/svelte/icons/camera';
  import Images from '@lucide/svelte/icons/images';
  import RotateCw from '@lucide/svelte/icons/rotate-cw';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import Check from '@lucide/svelte/icons/check';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';

  interface Page {
    id: string;
    assetId: string;
    name: string;
    type: 'image' | 'pdf';
    blob: Blob;
    width: number;
    height: number;
    url: string;
    /** What the reader found; gone again when the picture is turned. */
    read: ReadPage | null;
  }

  let stage = $state<'pick' | 'reading' | 'result'>('pick');
  let pages = $state.raw<Page[]>([]);
  let title = $state('');
  let titleTouched = false;
  let adding = $state(0);
  let error = $state<string | null>(null);
  let dragging = $state(false);
  /** Bytes the reader still has to download; null while not known, -1 when it is not available. */
  let toDownload = $state<number | null>(null);
  let unavailable = $state<string | null>(null);

  let progress = $state.raw<OmrProgress | null>(null);
  let readingPage = $state(0);
  let abort: AbortController | null = null;

  let layoutChoice = $state<'auto' | DetectLayout>('auto');
  let keyChoice = $state<'auto' | number>('auto');
  let timeChoice = $state('auto');

  let cameraInput = $state<HTMLInputElement | null>(null);
  let filesInput = $state<HTMLInputElement | null>(null);

  let guideCopied = $state(false);

  /** For reading the photo in a chat assistant instead: everything it needs to know, ready to paste. */
  async function copyGuide(): Promise<void> {
    try {
      await navigator.clipboard.writeText(`${AI_PAGE_GUIDE}\nPlease write the attached photo of a choir score as a Hangvilla score, following the instructions above.\n`);
      guideCopied = true;
      setTimeout(() => { guideCopied = false; }, 2500);
    } catch {
      error = `Copying is not allowed here. The instructions are at ${APP_ADDRESS}/llms.txt`;
    }
  }

  const LAYOUT_LABELS: Record<DetectLayout, string> = {
    melody: 'one voice', 'satb-2': 'S+A, T+B', 'sa-t-b': 'S+A, T, B', 's-a-tb': 'S, A, T+B', 's-a-b': 'S, A, B', 'one-per-staff': 'S, A, T, B',
  };
  const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1e6))} MB`;
  const keyLabel = (value: number) => KEY_SIGNATURES.find(key => key.value === value)?.label ?? String(value);

  const reading = $derived.by(() => {
    if (stage !== 'result') return null;
    const read = pages.map(page => page.read).filter((page): page is ReadPage => !!page);
    if (read.length !== pages.length) return null;
    return buildScoreReading(read, {
      title: title.trim() || 'Untitled',
      ...(layoutChoice === 'auto' ? {} : { layout: layoutChoice }),
      ...(keyChoice === 'auto' ? {} : { keySignature: keyChoice }),
      ...(timeChoice === 'auto' ? {} : { timeSignature: timeSignatureFromKey(timeChoice) }),
    });
  });
  const barsToCheck = $derived(new Set(reading?.checks.map(check => check.measure)).size);

  const overall = $derived.by(() => {
    if (!progress || progress.phase !== 'read' || !pages.length) return 0;
    const within = progress.staffs ? Math.min(1, (progress.staff + progress.part) / progress.staffs) : 0;
    const done = progress.words ? 0.93 + within * 0.07 : progress.again ? 0.72 + within * 0.21 : within * 0.72;
    return (readingPage + done) / pages.length;
  });

  // Opening: start clean, take the pictures handed over, ask how much there is to download.
  $effect(() => {
    if (!app.readerOpen) return;
    untrack(open);
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && stage !== 'reading') close(); };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      untrack(() => {
        abort?.abort();
        for (const page of pages) URL.revokeObjectURL(page.url);
        pages = [];
      });
    };
  });

  function open(): void {
    stage = 'pick';
    error = null;
    title = '';
    titleTouched = false;
    layoutChoice = 'auto';
    keyChoice = 'auto';
    timeChoice = 'auto';
    progress = null;
    const handed = app.readerFiles;
    if (handed.length) void addFiles(handed);
    readerDownloadSize().then(
      size => { toDownload = size; unavailable = null; if (!size) warmUpReader(); },
      (reason: unknown) => { toDownload = -1; unavailable = reason instanceof Error ? reason.message : String(reason); },
    );
  }

  // A phone that dims its screen also pauses the reading: keep it awake meanwhile.
  $effect(() => {
    if (stage !== 'reading' || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    navigator.wakeLock.request('screen').then(sentinel => { if (gone) void sentinel.release(); else lock = sentinel; }, () => {});
    return () => { gone = true; void lock?.release().catch(() => {}); };
  });

  function close(): void {
    abort?.abort();
    app.closeReader();
  }

  async function addFiles(files: File[]): Promise<void> {
    error = null;
    for (const file of files) {
      adding++;
      try {
        const source = await importSourceFile(file);
        if (!titleTouched && !title) title = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/^(img|image|dsc|pxl|scan|photo)\s*\d*\s*$/i, '').trim();
        pages = [...pages, ...source.pages.map(page => ({
          id: page.id,
          assetId: page.assetId,
          name: source.pages.length > 1 ? `${source.name}, page ${page.pageNumber}` : source.name,
          type: source.type,
          blob: page.blob,
          width: page.width,
          height: page.height,
          url: URL.createObjectURL(page.blob),
          read: null,
        }))];
      } catch (reason) {
        error = reason instanceof Error ? reason.message : `Could not open ${file.name}`;
      } finally {
        adding--;
      }
    }
  }

  function onPicked(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length) void addFiles(files);
  }

  function removePage(id: string): void {
    const page = pages.find(candidate => candidate.id === id);
    if (page) URL.revokeObjectURL(page.url);
    pages = pages.filter(candidate => candidate.id !== id);
  }

  async function turnPage(id: string): Promise<void> {
    const page = pages.find(candidate => candidate.id === id);
    if (!page) return;
    try {
      const turned = await rotatePageBlob(page.blob, 1);
      URL.revokeObjectURL(page.url);
      pages = pages.map(candidate => candidate.id === id ? { ...candidate, ...turned, url: URL.createObjectURL(turned.blob), read: null } : candidate);
    } catch (reason) {
      error = reason instanceof Error ? reason.message : 'Could not turn the picture';
    }
  }

  async function startReading(): Promise<void> {
    if (!pages.length) return;
    error = null;
    stage = 'reading';
    progress = null;
    abort = new AbortController();
    try {
      for (let index = 0; index < pages.length; index++) {
        readingPage = index;
        const page = pages[index];
        if (page.read?.text) continue;
        const read = await readPagePicture(page.blob, update => { progress = update; }, abort.signal);
        pages = pages.map(candidate => candidate.id === page.id ? { ...candidate, read } : candidate);
        progress = { phase: 'read', staff: 0, staffs: 0, part: 0, again: false };
      }
      toDownload = 0;
      stage = 'result';
      // The title printed on the page, unless one was typed.
      if (!titleTouched && reading?.title) title = reading.title;
    } catch (reason) {
      stage = 'pick';
      if (!(reason instanceof ReadingCancelled)) error = reason instanceof Error ? reason.message : String(reason);
    } finally {
      abort = null;
    }
  }

  async function create(): Promise<void> {
    if (!reading || !reading.bars) return;
    const plain = pageTextToSheet(reading.page);
    const sheet = app.addImportedSheet((reading.layout === 'satb-2' ? choirOnTwoStaves(plain) : null) ?? voicesOnSharedStaves(plain, layoutVoices(reading.layout)));
    app.setMode('edit');
    const check = toReadingCheck(sheet, reading.checks, reading.places, pages.map(page => page.assetId));
    const first = sheet.staves[0]?.measures.findIndex(measure => measure.id === check.checks[0]?.measureId) ?? -1;
    const assets = pages.map(page => ({ id: page.assetId, blob: page.blob }));
    void readingCheck.start(check, assets);
    app.goToMeasure(Math.max(0, first));
    // The pictures stay with the score: for the check strip, and for typing over them ("From picture").
    const project = createTraceProject(sheet.id, pages[0].name, pages.some(page => page.type === 'pdf') ? 'pdf' : 'image',
      pages.map((page, index) => ({ id: page.id, assetId: page.assetId, width: page.width, height: page.height, pageNumber: index + 1 })));
    app.notify(barsToCheck ? `${reading.bars} bars read. ${barsToCheck} to compare with the photo.` : `${reading.bars} bars read.`);
    app.closeReader();
    try {
      await traceStorage.replace(project, assets);
    } catch {
      app.notify('The score is saved, but the photos could not be kept on this device.', 'warn');
    }
  }
</script>

{#if app.readerOpen}
  <div class="rp-scrim" role="presentation" onclick={() => { if (stage !== 'reading') close(); }}></div>
  <div class="rp-dialog" role="dialog" aria-modal="true" aria-labelledby="rp-title">
    <header class="rp-head">
      {#if stage === 'result'}
        <button class="rp-icon" onclick={() => { stage = 'pick'; }} aria-label="Back to the pictures"><ArrowLeft size={18} /></button>
      {/if}
      <h2 id="rp-title">{stage === 'result' ? 'Here is what was read' : 'New score from a photo'}</h2>
      <button class="rp-icon" onclick={close} aria-label="Close"><X size={18} /></button>
    </header>

    {#if stage === 'pick'}
      <div
        class={['rp-body', { 'rp-dragging': dragging }]}
        role="group"
        aria-label="Pictures of the pages"
        ondragover={(event) => { event.preventDefault(); dragging = true; }}
        ondragleave={() => { dragging = false; }}
        ondrop={(event) => { event.preventDefault(); dragging = false; void addFiles([...(event.dataTransfer?.files ?? [])]); }}
      >
        {#if unavailable}
          <p class="rp-warn"><TriangleAlert size={16} /> {unavailable}</p>
        {/if}
        {#if error}
          <p class="rp-warn"><TriangleAlert size={16} /> {error}</p>
        {/if}

        <div class="rp-sources">
          <button class="rp-source" onclick={() => cameraInput?.click()}>
            <Camera size={22} />
            <strong>Take a photo</strong>
            <span>One page per photo</span>
          </button>
          <button class="rp-source" onclick={() => filesInput?.click()}>
            <Images size={22} />
            <strong>Choose pictures or a PDF</strong>
            <span>Several pages at once is fine</span>
          </button>
          <input bind:this={cameraInput} type="file" accept="image/*" capture="environment" hidden onchange={onPicked} />
          <input bind:this={filesInput} type="file" accept="image/*,application/pdf,.pdf" multiple hidden onchange={onPicked} />
        </div>

        {#if pages.length || adding}
          <ol class="rp-pages">
            {#each pages as page, index (page.id)}
              <li>
                <img src={page.url} alt={`Page ${index + 1}`} />
                <span class="rp-page-no">{index + 1}</span>
                <div class="rp-page-actions">
                  <button onclick={() => turnPage(page.id)} aria-label={`Turn page ${index + 1}`} title="Turn a quarter"><RotateCw size={15} /></button>
                  <button onclick={() => removePage(page.id)} aria-label={`Remove page ${index + 1}`} title="Remove"><Trash2 size={15} /></button>
                </div>
              </li>
            {/each}
            {#if adding}
              <li class="rp-page-wait" aria-label="Opening the picture"><span class="rp-spin"></span></li>
            {/if}
          </ol>
          <label class="rp-field">
            <span>Title</span>
            <input bind:value={title} oninput={() => { titleTouched = true; }} placeholder="e.g. 87. Magasztaljuk Istenünket" enterkeyhint="done" />
          </label>
        {:else}
          <ul class="rp-tips">
            <li>Hold the phone straight above the page, with the whole page in the picture.</li>
            <li>Daylight or a bright lamp, no shadow of your hand.</li>
            <li>Worn or photocopied pages are fine. Notes, rests, ties, key, time, tempo and the printed words are read.</li>
          </ul>
        {/if}
        <p class="rp-note rp-assistant">
          Prefer a chat assistant (ChatGPT, Claude, Gemini)?
          <button class="rp-link" onclick={copyGuide}>{guideCopied ? 'Copied: paste it into the chat with your photo' : 'Copy the instructions for it'}</button>
          It answers with a link that opens the score here.
        </p>
      </div>
      <footer class="rp-foot">
        <p class="rp-note">
          {#if toDownload && toDownload > 0}
            The first reading downloads the note reader ({megabytes(toDownload)}, once). After that it works without internet.
          {:else}
            Everything happens on this device: your pictures are not sent anywhere.
          {/if}
          Notes are read with <a href="https://github.com/liebharc/homr" target="_blank" rel="noreferrer">homr</a>'s open model (AGPL-3.0), words with <a href="https://github.com/PaddlePaddle/PaddleOCR" target="_blank" rel="noreferrer">PaddleOCR</a>'s (Apache-2.0).
        </p>
        <button class="rp-primary" onclick={startReading} disabled={!pages.length || adding > 0 || !!unavailable}>
          {pages.length > 1 ? `Read ${pages.length} pages` : 'Read the page'}
        </button>
      </footer>

    {:else if stage === 'reading'}
      <div class="rp-body rp-center" aria-live="polite">
        {#if !progress || progress.phase === 'start'}
          <span class="rp-spin rp-spin-big"></span>
          <p class="rp-big">Starting the note reader…</p>
        {:else if progress.phase === 'download'}
          <p class="rp-big">Downloading the note reader</p>
          <div class="rp-bar"><i style={`width:${(progress.loaded / Math.max(1, progress.total)) * 100}%`}></i></div>
          <p class="rp-note">{megabytes(progress.loaded)} of {megabytes(progress.total)} · only this once</p>
        {:else}
          <p class="rp-big">
            {pages.length > 1 ? `Page ${readingPage + 1} of ${pages.length}` : 'Reading the page'}
          </p>
          <div class="rp-bar"><i style={`width:${overall * 100}%`}></i></div>
          <p class="rp-note">
            {#if !progress.staffs}
              Finding the staffs…
            {:else if progress.words}
              Reading the words
            {:else if progress.again}
              Looking again at staff {Math.min(progress.staff + 1, progress.staffs)}, where a bar did not add up
            {:else}
              Staff {Math.min(progress.staff + 1, progress.staffs)} of {progress.staffs}
            {/if}
          </p>
        {/if}
        <p class="rp-note">Keep Hangvilla open while it reads.</p>
      </div>
      <footer class="rp-foot">
        <span></span>
        <button class="rp-secondary" onclick={() => abort?.abort()}>Stop</button>
      </footer>

    {:else if reading}
      <div class="rp-body">
        {#if reading.bars}
          <div class="rp-summary">
            <div><strong>{reading.bars}</strong><span>bars</span></div>
            <div><strong>{barsToCheck}</strong><span>to compare with the photo</span></div>
          </div>
          <p class="rp-note">
            {#if barsToCheck}
              After opening, the photo of each such bar is shown above the score, with what to look at. Fix it with the usual keys.
            {:else}
              Nothing stood out. The photo stays beside the score if you want to compare.
            {/if}
          </p>
        {/if}
        {#each reading.pages as page, index (index)}
          {#if !page.staffs || !page.bars}
            <p class="rp-warn"><TriangleAlert size={16} /> No staffs were found on page {index + 1}. Go back and turn it upright, or take the photo again from straight above.</p>
          {/if}
        {/each}
        {#if pages.some(page => !page.read?.text)}
          <p class="rp-warn"><TriangleAlert size={16} /> The words were not read: that part of the reader ({megabytes(5e6)}) must be downloaded once. Connect to the internet, go back and read again, or type the words later.</p>
        {/if}

        <label class="rp-field">
          <span>Title</span>
          <input bind:value={title} oninput={() => { titleTouched = true; }} placeholder="Untitled" enterkeyhint="done" />
        </label>
        <div class="rp-grid">
          <label class="rp-field">
            <span>Staffs</span>
            <select bind:value={layoutChoice}>
              <option value="auto">Auto ({LAYOUT_LABELS[reading.found.layout]})</option>
              <option value="melody">One voice (melody only)</option>
              <option value="satb-2">Two staffs (S+A, T+B)</option>
              <option value="sa-t-b">Three staffs (S+A, T, B)</option>
              <option value="s-a-tb">Three staffs (S, A, T+B)</option>
              <option value="s-a-b">Three voices (S, A, B)</option>
              <option value="one-per-staff">Four staffs (S, A, T, B)</option>
            </select>
          </label>
          <label class="rp-field">
            <span>Key</span>
            <select bind:value={keyChoice}>
              <option value="auto">Auto ({keyLabel(reading.found.keySignature)})</option>
              {#each KEY_SIGNATURES as key (key.value)}
                <option value={key.value}>{key.label}</option>
              {/each}
            </select>
          </label>
          <label class="rp-field">
            <span>Time</span>
            <select bind:value={timeChoice}>
              <option value="auto">Auto ({reading.found.timeSignature.join('/')})</option>
              {#each TIME_SIGNATURES as time (timeSignatureKey(time))}
                <option value={timeSignatureKey(time)}>{timeSignatureLabel(time)}</option>
              {/each}
            </select>
          </label>
        </div>
      </div>
      <footer class="rp-foot">
        <p class="rp-note">Wrong staffs, key or time? Change it here: the bars are counted again at once.</p>
        <button class="rp-primary" onclick={create} disabled={!reading.bars}><Check size={16} /> Open the score</button>
      </footer>
    {/if}
  </div>
{/if}

<style>
  .rp-scrim {
    position: fixed;
    inset: 0;
    z-index: 70;
    background: rgb(10 14 17 / 0.42);
  }

  .rp-dialog {
    position: fixed;
    z-index: 71;
    inset: 50% auto auto 50%;
    translate: -50% -50%;
    display: flex;
    flex-direction: column;
    width: min(620px, calc(100vw - 32px));
    max-height: min(88dvh, 820px);
    border-radius: 16px;
    background: var(--surface);
    color: var(--ink);
    box-shadow: 0 24px 60px rgb(0 0 0 / 0.28);
    overflow: hidden;
  }

  .rp-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 12px 10px 16px;
    border-bottom: 1px solid var(--line);
  }

  .rp-head h2 {
    flex: 1;
    margin: 0;
    font-size: 16px;
    font-weight: 700;
  }

  .rp-icon {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--ink-2);
  }

  .rp-icon:hover { background: var(--surface-2); }

  .rp-body {
    display: grid;
    align-content: start;
    gap: 14px;
    min-height: 220px;
    padding: 16px;
    overflow-y: auto;
  }

  .rp-body.rp-dragging { outline: 2px dashed var(--accent); outline-offset: -8px; }

  .rp-center {
    place-items: center;
    align-content: center;
    text-align: center;
    min-height: 280px;
  }

  .rp-sources {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .rp-source {
    display: grid;
    justify-items: center;
    gap: 4px;
    padding: 18px 10px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface-2);
    color: var(--ink);
    text-align: center;
  }

  .rp-source:hover { border-color: var(--accent); }
  .rp-source strong { font-size: 14px; }
  .rp-source span { color: var(--ink-3); font-size: 12px; }
  .rp-source :global(svg) { color: var(--accent); }

  .rp-pages {
    display: flex;
    gap: 10px;
    margin: 0;
    padding: 2px 2px 6px;
    list-style: none;
    overflow-x: auto;
  }

  .rp-pages li {
    position: relative;
    flex: 0 0 auto;
    width: 104px;
    height: 140px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: white;
    overflow: hidden;
  }

  .rp-pages img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .rp-page-no {
    position: absolute;
    top: 5px;
    left: 5px;
    min-width: 22px;
    padding: 1px 6px;
    border-radius: 999px;
    background: rgb(20 24 28 / 0.72);
    color: white;
    font-size: 12px;
    font-weight: 700;
    text-align: center;
  }

  .rp-page-actions {
    position: absolute;
    inset: auto 0 0 0;
    display: flex;
    justify-content: space-between;
    padding: 4px;
    background: linear-gradient(transparent, rgb(20 24 28 / 0.55));
  }

  .rp-page-actions button {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border: 0;
    border-radius: 8px;
    background: rgb(255 255 255 / 0.92);
    color: var(--ink);
  }

  .rp-page-wait { display: grid; place-items: center; }

  .rp-tips {
    display: grid;
    gap: 6px;
    margin: 0;
    padding-left: 18px;
    list-style: disc;
    color: var(--ink-2);
    font-size: 13px;
    line-height: 1.45;
  }

  .rp-field {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  .rp-field span {
    color: var(--ink-3);
    font-size: 11px;
    font-weight: 600;
  }

  .rp-field input,
  .rp-field select {
    width: 100%;
    height: 42px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: white;
    color: var(--ink);
    font-size: 16px; /* smaller text makes iOS zoom the page on focus */
  }

  .rp-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
  }

  .rp-summary {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .rp-summary div {
    display: grid;
    gap: 2px;
    padding: 12px 14px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface-2);
  }

  .rp-summary strong { font-size: 26px; line-height: 1; }
  .rp-summary span { color: var(--ink-3); font-size: 12px; }

  .rp-warn {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin: 0;
    padding: 10px 12px;
    border-radius: 10px;
    background: color-mix(in oklch, var(--accent) 10%, var(--surface));
    color: var(--ink);
    font-size: 13px;
    line-height: 1.4;
  }

  .rp-warn :global(svg) { flex: none; margin-top: 1px; color: var(--accent); }

  .rp-link {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-weight: 600;
    text-decoration: underline;
  }

  .rp-note :global(a) { color: inherit; text-decoration: underline; }

  .rp-note {
    margin: 0;
    color: var(--ink-3);
    font-size: 12px;
    line-height: 1.45;
  }

  .rp-big {
    margin: 0;
    font-size: 17px;
    font-weight: 650;
  }

  .rp-bar {
    width: min(360px, 100%);
    height: 8px;
    border-radius: 999px;
    background: var(--surface-2);
    overflow: hidden;
  }

  .rp-bar i {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--accent);
    transition: width 300ms ease;
  }

  .rp-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
    border-top: 1px solid var(--line);
  }

  .rp-foot .rp-note { flex: 1; }

  .rp-primary,
  .rp-secondary {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    flex: none;
    min-height: 44px;
    padding: 0 18px;
    border-radius: 10px;
    font-size: 14px;
    font-weight: 650;
  }

  .rp-primary {
    border: 0;
    background: var(--accent);
    color: white;
  }

  .rp-primary:disabled { opacity: 0.45; }

  .rp-secondary {
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
  }

  .rp-spin {
    width: 22px;
    height: 22px;
    border: 3px solid var(--line);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: rp-turn 800ms linear infinite;
  }

  .rp-spin-big { width: 34px; height: 34px; }

  @keyframes rp-turn { to { rotate: 360deg; } }

  @media (max-width: 640px) {
    .rp-dialog {
      inset: 0;
      translate: none;
      width: 100vw;
      max-height: none;
      height: 100dvh;
      border-radius: 0;
      padding-top: env(safe-area-inset-top);
    }

    .rp-body { flex: 1; }
    .rp-grid { grid-template-columns: 1fr; }
    .rp-foot { flex-direction: column; align-items: stretch; }
    .rp-primary, .rp-secondary { width: 100%; }
  }

  @media (prefers-reduced-motion: reduce) {
    .rp-spin { animation-duration: 2400ms; }
    .rp-bar i { transition: none; }
  }
</style>
