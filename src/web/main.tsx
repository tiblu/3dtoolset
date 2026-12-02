import { render } from 'preact';
import { registerSW } from 'virtual:pwa-register';
import { App } from './app.tsx';
import './styles.css';

render(<App />, document.getElementById('app')!);

// offline: the service worker caches the app; updates apply on the next visit
registerSW({ immediate: true });
