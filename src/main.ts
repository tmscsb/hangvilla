import { mount } from 'svelte';
import App from './App.svelte';
import '@vexflow-fonts/bravura/index.css'; // Bravura music font (OFL) for the note icons
import './app.css';

import { hideOpening, newestVersion } from '$lib/opening';
import { app as state } from '$lib/state.svelte';
import { createBrowserLibrary, openLibrary } from '$lib/library-storage';

// A new version comes first: this one then never opens, the page loads again as the new one.
await newestVersion();

// The scores are read from this device before anything is drawn. Should the files not
// open, browser storage is used; the editor starts either way rather than a blank page.
await state.open(openLibrary())
  .catch(() => state.open(createBrowserLibrary()))
  .catch(error => { console.error('Could not open the library', error); });

const app = mount(App, {
  target: document.getElementById('app')!,
});

hideOpening();

export default app;
