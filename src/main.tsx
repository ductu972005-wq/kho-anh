import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

declare global {
  interface Window {
    __khoAnhBusy?: boolean;
    __khoAnhApplyPendingUpdate?: () => void;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

if ('serviceWorker' in navigator) {
  let pendingReload = false;
  let hasReloaded = false;
  const hadControllerOnBoot = Boolean(navigator.serviceWorker.controller);

  const safeReloadForUpdate = () => {
    if (hasReloaded) return;
    if (window.__khoAnhBusy) {
      pendingReload = true;
      return;
    }
    try {
      const lastReload = Number(sessionStorage.getItem('kho_anh_sw_reload_at') || '0');
      if (Date.now() - lastReload < 10_000) return;
      sessionStorage.setItem('kho_anh_sw_reload_at', String(Date.now()));
    } catch {
      // Ignore storage restriction
    }
    hasReloaded = true;
    window.location.reload();
  };

  window.__khoAnhApplyPendingUpdate = () => {
    if (pendingReload && !window.__khoAnhBusy) {
      pendingReload = false;
      safeReloadForUpdate();
    }
  };

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Only auto-reload when upgrading from an existing SW version (never on first install)
    if (hadControllerOnBoot) {
      safeReloadForUpdate();
    }
  });

  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        const checkUpdate = () => {
          if (!navigator.onLine) return;
          void reg.update().catch(() => {});
        };

        // Check immediately on boot, when back online, when returning to app, and every 5 min
        checkUpdate();
        window.addEventListener('online', checkUpdate);
        window.addEventListener('focus', checkUpdate);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') checkUpdate();
        });
        window.setInterval(checkUpdate, 5 * 60 * 1000);
      })
      .catch(() => {
        // Ignore registration failures in unsupported or embedded webviews
      });
  });
}
