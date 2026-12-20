import { mount } from 'svelte';
import App from './App.svelte';
import '@vexflow-fonts/bravura/index.css'; // Bravura music font (OFL) for the note icons
import './app.css';

const app = mount(App, {
  target: document.getElementById('app')!,
});

export default app;
