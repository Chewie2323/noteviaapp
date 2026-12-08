import React from 'react';
import ReactDOM from 'react-dom/client';
import 'katex/dist/katex.min.css';
import './styles/index.css';
import App from './App';
import { ToastHost } from './lib/app';
import { initNative } from './lib/native';
import { bootTheme } from './lib/theme';
import { inkIdle } from './canvas/inkActivity';
import { Capacitor } from '@capacitor/core';

if (localStorage.getItem('nv-theme') === 'dark') document.documentElement.classList.add('dark');
bootTheme();
initNative();
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><ToastHost><App /></ToastHost></React.StrictMode>);

// The service worker is for the web/PWA only. Inside the Capacitor app the files are already bundled, and a worker there serves
// stale copies of the app and reloads the page under the pen. So: never register it natively, and remove any that an earlier
// build installed (the old build registered one on every launch).
if ('serviceWorker' in navigator && Capacitor.isNativePlatform()) {
  navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
  if (window.caches) caches.keys().then((ks) => ks.forEach((k) => caches.delete(k))).catch(() => {});
} else if ('serviceWorker' in navigator) {
  if (import.meta.env.PROD && location.protocol.startsWith('http')) navigator.serviceWorker.register('/sw.js').catch(() => {});
  // Pick up new versions promptly (iPad home-screen apps otherwise keep running the old build until they are fully closed).
  let hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  const reloadWhenIdle = () => { if (reloading) return; if (!inkIdle(2500)) { setTimeout(reloadWhenIdle, 1500); return; } reloading = true; location.reload(); };
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) reloadWhenIdle(); hadController = true; });
  const check = () => { if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {}); };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
}
