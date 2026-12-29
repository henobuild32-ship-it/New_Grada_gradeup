'use client';

import { useEffect } from 'react';

/** Vérification périodique des mises à jour du service worker. */
const UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;

/** Vrai si l'utilisateur est en train de saisir du texte (éviter de recharger). */
function isTyping(): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  return (
    active instanceof HTMLElement &&
    (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)
  );
}

/**
 * Enregistre le service worker de la PWA et applique automatiquement les
 * mises à jour :
 *  - `updateViaCache: 'none'` : le navigateur va toujours voir sw.js sur le réseau ;
 *  - `registration.update()` périodique + au retour sur l'onglet ;
 *  - `controllerchange` : le nouveau SW (skipWaiting) prend la main → rechargement
 *    automatique pour servir les nouveaux fichiers (sans écraser une saisie en cours).
 */
export default function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    // A production worker may remain in public/sw.js after a build. Never let
    // it cache Next dev chunks; use a tiny push-only worker locally instead.
    if (process.env.NODE_ENV !== 'production') {
      const cleanupKey = 'gradeup:dev-service-worker-cleared';
      let alreadyReloaded = false;
      let canStoreReloadFlag = true;
      try {
        alreadyReloaded = window.sessionStorage.getItem(cleanupKey) === '1';
      } catch {
        canStoreReloadFlag = false;
      }

      let disposed = false;
      void navigator.serviceWorker
        .getRegistrations()
        .then(async (registrations) => {
          const isDevWorker = (scriptUrl: string | undefined) => {
            if (!scriptUrl) return false;
            try {
              return new URL(scriptUrl).pathname === '/dev-sw.js';
            } catch {
              return false;
            }
          };
          const controllerUrl = navigator.serviceWorker.controller?.scriptURL;
          const controllerWasStale = Boolean(controllerUrl && !isDevWorker(controllerUrl));
          const staleRegistrations = registrations.filter((registration) =>
            ![registration.active, registration.waiting, registration.installing]
              .some((worker) => isDevWorker(worker?.scriptURL))
          );
          const hadStaleRegistration = staleRegistrations.length > 0;
          await Promise.all(staleRegistrations.map((registration) => registration.unregister()));
          await navigator.serviceWorker.register('/dev-sw.js', { scope: '/', updateViaCache: 'none' });

          // Detach an old production worker once, then keep the push-only worker.
          if (!disposed && (controllerWasStale || hadStaleRegistration) && canStoreReloadFlag && !alreadyReloaded) {
            window.sessionStorage.setItem(cleanupKey, '1');
            window.location.reload();
          }
        })
        .catch((error: unknown) => {
          console.warn('[PWA] Could not clear a stale development service worker:', error);
        });

      return () => {
        disposed = true;
      };
    }

    // Capture AVANT l'enregistrement : à la toute première installation il n'y
    // a aucun contrôleur, inutile de recharger la page.
    const hadControllerBefore = !!navigator.serviceWorker.controller;

    let disposed = false;
    let refreshing = false;
    let pendingReload = false;
    let registration: ServiceWorkerRegistration | null = null;
    let intervalId: number | null = null;

    const reload = () => {
      if (refreshing || disposed) return;
      if (isTyping()) {
        // L'utilisateur écrit : on rechargera dès qu'il quitte le champ.
        pendingReload = true;
        return;
      }
      refreshing = true;
      window.location.reload();
    };

    const onControllerChange = () => {
      if (!hadControllerBefore || refreshing || disposed) return;
      reload();
    };

    const onFocusOut = () => {
      if (!pendingReload) return;
      pendingReload = false;
      window.setTimeout(reload, 400);
    };

    const checkForUpdate = () => {
      if (!registration) return;
      void registration.update().catch(() => {
        // Hors ligne : la prochaine vérification reprendra.
      });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    };

    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('visibilitychange', onVisibilityChange);

    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        if (disposed) return;
        registration = reg;
        // The first visit may precede worker activation. Keep a session-free shell
        // plus same-origin versioned scripts and styles already used by this app.
        void navigator.serviceWorker.ready.then(async()=>{
          if(disposed || !navigator.onLine || !('caches' in window) || window.location.pathname!=='/app')return;
          const assets=performance.getEntriesByType('resource').map(r=>new URL(r.name))
            .filter(u=>u.origin===location.origin && u.pathname.startsWith('/_next/static/') && /\.(js|css)$/.test(u.pathname));
          const shell=await caches.open('gradeup-shell');
          const cached=await shell.match('/app');
          if(cached && cached.headers.get('x-gradeup-build')===process.env.NEXT_PUBLIC_BUILD_VERSION)return;
          const html=await fetch('/app',{credentials:'omit',cache:'no-store',headers:{Accept:'text/html'}});
          if(!html.ok || html.redirected || !html.headers.get('Content-Type')?.includes('text/html'))return;
          const doc=new DOMParser().parseFromString(await html.clone().text(),'text/html');
          for(const tag of doc.querySelectorAll('script[src],link[rel=stylesheet]')){
            const src=tag.getAttribute('src') || tag.getAttribute('href');
            if(!src)continue;
            const u=new URL(src,location.origin);
            if(u.origin===location.origin && u.pathname.startsWith('/_next/static/'))assets.push(u);
          }
          const urls=[...new Set(assets.map(u=>u.href))];
          const scripts=await caches.open('gradeup-scripts');
          const styles=await caches.open('gradeup-assets-cache');
          async function fill(){
            while(urls.length){
              const url=urls.pop()!;
              const cache=new URL(url).pathname.endsWith('.css')?styles:scripts;
              if(!await cache.match(url))await cache.add(url);
            }
          }
          await Promise.all([fill(),fill(),fill()]);
          await shell.put('/app',new Response(await html.text(),{headers:{
            'content-type':'text/html; charset=utf-8','x-gradeup-build':process.env.NEXT_PUBLIC_BUILD_VERSION||'dev'
          }}));
        }).catch(()=>undefined);
        checkForUpdate();
        intervalId = window.setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);
      })
      .catch((error: unknown) => {
        console.warn('[PWA] Service worker registration failed:', error);
      });

    return () => {
      disposed = true;
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (intervalId !== null) window.clearInterval(intervalId);
    };
  }, []);

  return null;
}
