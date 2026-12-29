'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { RefreshCw, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { APP_VERSION, APP_VERSION_LABEL } from '@/lib/app-version';

const VERSION_KEY = 'gradeup-app-version';
const UPDATE_KEY_PREFIX = 'gradeup-pwa-update';

async function workerFingerprint(worker: ServiceWorker): Promise<string> {
  try {
    const response = await fetch(worker.scriptURL, { cache: 'no-store' });
    if (!response.ok) throw new Error('worker unavailable');
    const bytes = await response.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    // Fallback for restricted browsers. Dismissal remains scoped to this build.
    return `${APP_VERSION}:${worker.scriptURL}`;
  }
}

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key: string): void {
  try {
    localStorage.setItem(key, '1');
  } catch {
    // The in-memory guards still prevent repeat prompts for this page session.
  }
}

/** Propose chaque version PWA une seule fois, même si l'utilisateur diffère. */
export default function PWAUpdateManager() {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const [available, setAvailable] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [progress, setProgress] = useState(0);
  const pendingFingerprint = useRef<string | null>(null);
  const seenFingerprints = useRef(new Set<string>());
  const dismissedFingerprints = useRef(new Set<string>());
  const watchedRegistrations = useRef(new WeakSet<ServiceWorkerRegistration>());

  useEffect(() => {
    // The development worker is push-only and Next dev restarts are not releases.
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    let disposed = false;
    let timer: number | undefined;

    const notifyOnce = async (fingerprint: string) => {
      const key = `${UPDATE_KEY_PREFIX}:notified:${fingerprint}`;
      if (readFlag(key) || seenFingerprints.current.has(fingerprint)) return;
      seenFingerprints.current.add(fingerprint);
      writeFlag(key);
      if ('Notification' in window && Notification.permission === 'granted') {
        try {
          const reg = await navigator.serviceWorker.ready;
          await reg.showNotification('Nouvelle mise à jour GradeUp', {
            body: `GradeUp ${APP_VERSION_LABEL} est disponible.`,
            icon: '/logo-gradeup-mark.png',
            badge: '/logo-gradeup-mark.png',
            tag: `gradeup-update-${fingerprint}`,
            data: { url: '/' },
          });
        } catch {
          // Le dialogue intégré reste disponible si le navigateur refuse la notification.
        }
      }
    };

    const offerWaiting = async (reg: ServiceWorkerRegistration) => {
      const worker = reg.waiting;
      if (!worker || disposed) return;
      const fingerprint = await workerFingerprint(worker);
      if (disposed) return;
      const dismissedKey = `${UPDATE_KEY_PREFIX}:dismissed:${fingerprint}`;
      if (dismissedFingerprints.current.has(fingerprint) || readFlag(dismissedKey)) return;
      pendingFingerprint.current = fingerprint;
      setRegistration(reg);
      setAvailable(true);
      await notifyOnce(fingerprint);
    };

    const watchRegistration = (reg: ServiceWorkerRegistration) => {
      if (watchedRegistrations.current.has(reg)) return;
      watchedRegistrations.current.add(reg);
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed' && reg.waiting) void offerWaiting(reg);
        });
      });
    };

    const checkForUpdate = async () => {
      try {
        const reg = await navigator.serviceWorker.ready;
        if (disposed) return;
        watchRegistration(reg);
        await offerWaiting(reg);
        await reg.update();
        // `updatefound` catches newly installed workers; this also covers a worker
        // that finished installing during the update request.
        await offerWaiting(reg);
      } catch {
        // Hors ligne ou service worker indisponible : la prochaine vérification reprendra.
      }
    };

    try {
      const stored = localStorage.getItem(VERSION_KEY);
      if (stored !== APP_VERSION) {
        localStorage.setItem(VERSION_KEY, APP_VERSION);
        if (stored) {
          toast.success(`GradeUp ${APP_VERSION_LABEL} est à jour`, {
            description: 'La dernière version vient d’être installée.',
            duration: 4000,
            id: `gradeup-version-${APP_VERSION}`,
          });
        }
      }
    } catch {
      // Stockage indisponible : les mises à jour restent automatiques.
    }

    timer = window.setTimeout(() => void checkForUpdate(), 0);
    const interval = window.setInterval(() => void checkForUpdate(), 30 * 60 * 1000);
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      window.clearInterval(interval);
    };
  }, []);

  const dismiss = () => {
    const fingerprint = pendingFingerprint.current;
    if (fingerprint) {
      dismissedFingerprints.current.add(fingerprint);
      writeFlag(`${UPDATE_KEY_PREFIX}:dismissed:${fingerprint}`);
    }
    setAvailable(false);
  };

  const applyUpdate = async () => {
    setUpdating(true);
    const started = Date.now();
    await new Promise<void>((resolve) => {
      const progressTimer = window.setInterval(() => {
        const next = Math.min(100, Math.round(((Date.now() - started) / 1200) * 100));
        setProgress(next);
        if (next >= 100) {
          window.clearInterval(progressTimer);
          resolve();
        }
      }, 50);
    });
    try {
      localStorage.setItem(VERSION_KEY, APP_VERSION);
    } catch {
      // Sans impact sur l'installation.
    }
    registration?.waiting?.postMessage({ type: 'SKIP_WAITING' });
    window.location.reload();
  };

  return (
    <Dialog open={available} onOpenChange={(open) => {
      if (updating) return;
      if (!open) dismiss();
      else setAvailable(true);
    }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RefreshCw className="w-5 h-5 text-blue-600" />
            Nouvelle mise à jour disponible
          </DialogTitle>
          <DialogDescription>GradeUp {APP_VERSION_LABEL} est prêt à être installé.</DialogDescription>
        </DialogHeader>
        {updating ? (
          <div className="space-y-3 py-4">
            <p className="text-sm font-semibold text-center">Mise à jour en cours : {progress}%</p>
            <div className="h-2.5 rounded-full bg-muted overflow-hidden">
              <div className="h-full bg-gradient-to-r from-emerald-500 to-emerald-600 transition-[width] duration-100 rounded-full" style={{ width: `${progress}%` }} />
            </div>
            <p className="text-xs text-muted-foreground text-center">Ne fermez pas cette page pendant la mise à jour...</p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
              <span>Corrections de bugs et nouvelles fonctionnalités</span>
            </div>
            <Button onClick={applyUpdate} className="w-full gap-2">
              <RefreshCw className="h-4 w-4" />Mettre à jour maintenant
            </Button>
            <Button onClick={dismiss} variant="ghost" className="w-full" size="sm">Plus tard</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
