import React from 'react';
import ReactDOM from 'react-dom/client';
import 'katex/dist/katex.min.css';
import './styles/index.css';
import App from './App';
import { ToastHost } from './lib/app';
import { initNative } from './lib/native';
import { bootTheme } from './lib/theme';
import { inkIdle } from './canvas/inkActivity';

if (localStorage.getItem('nv-theme') === 'dark') document.documentElement.classList.add('dark');
bootTheme();
initNative();
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><ToastHost><App /></ToastHost></React.StrictMode>);

// Pick up new versions promptly (iPad home-screen apps otherwise keep running the old build until they are fully closed).
if ('serviceWorker' in navigator) {
  let hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  const reloadWhenIdle = () => { if (reloading) return; if (!inkIdle(2500)) { setTimeout(reloadWhenIdle, 1500); return; } reloading = true; location.reload(); };
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) reloadWhenIdle(); hadController = true; });
  const check = () => { if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {}); };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
}
