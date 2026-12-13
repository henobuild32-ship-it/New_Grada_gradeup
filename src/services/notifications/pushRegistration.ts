export type PushRegistrationResult =
  | { ok: true }
  | { ok: false; reason: 'unsupported' | 'permission' | 'configuration' | 'service-worker' | 'subscription' | 'server'; message: string };

const pendingRegistrations = new Map<string, Promise<PushRegistrationResult>>();

function urlBase64ToUint8Array(base64String: string) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function waitForActiveRegistration(registration: ServiceWorkerRegistration): Promise<ServiceWorkerRegistration> {
  if (registration.active) return Promise.resolve(registration);
  const worker = registration.installing ?? registration.waiting;
  if (!worker) return Promise.reject(new Error('Le service de notifications ne démarre pas.'));

  return new Promise<ServiceWorkerRegistration>((resolve, reject) => {
    let timer: number | null = null;
    let checkState = () => {};
    const finish = (callback: () => void) => {
      if (timer !== null) window.clearTimeout(timer);
      worker.removeEventListener('statechange', checkState);
      callback();
    };
    checkState = () => {
      if (registration.active || worker.state === 'activated') {
        finish(() => resolve(registration));
      } else if (worker.state === 'redundant') {
        finish(() => reject(new Error('Le service de notifications a été interrompu.')));
      }
    };
    timer = window.setTimeout(() => {
      finish(() => reject(new Error('Le service de notifications met trop de temps à démarrer.')));
    }, 8_000);
    worker.addEventListener('statechange', checkState);
    checkState();
  });
}

async function registerForUser(userId: string): Promise<PushRegistrationResult> {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !window.isSecureContext
  ) {
    return { ok: false, reason: 'unsupported', message: 'Ce navigateur ne prend pas en charge les notifications push.' };
  }
  if (Notification.permission !== 'granted') {
    return { ok: false, reason: 'permission', message: 'Autorisez les notifications dans la demande du navigateur.' };
  }

  const publicVapidKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!publicVapidKey) {
    return { ok: false, reason: 'configuration', message: 'La clé Web Push publique n’est pas configurée.' };
  }

  try {
    const workerPath = process.env.NODE_ENV === 'production' ? '/sw.js' : '/dev-sw.js';
    const registration = await withTimeout(
      (async () => {
        const existing = await navigator.serviceWorker.getRegistration('/');
        const workers = [existing?.active, existing?.waiting, existing?.installing].filter((worker): worker is ServiceWorker => Boolean(worker));
        const hasExpectedWorker = workers.some((worker) => new URL(worker.scriptURL).pathname === workerPath);
        if (existing && hasExpectedWorker) return existing;
        if (existing) await existing.unregister();
        return navigator.serviceWorker.register(workerPath, { scope: '/', updateViaCache: 'none' });
      })(),
      10_000,
      'Le service de notifications ne répond pas. Rechargez la page et réessayez.'
    );
    // Wait for this exact registration only when needed. `serviceWorker.ready`
    // can resolve against a stale registration and was awaited even when this
    // worker was already active, making activation unnecessarily slow.
    const activeRegistration = await waitForActiveRegistration(registration);

    const existingSubscription = await withTimeout(
      activeRegistration.pushManager.getSubscription(),
      8_000,
      'La vérification des notifications a expiré.'
    );
    const subscription = existingSubscription ?? await withTimeout(
      activeRegistration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicVapidKey),
      }),
      12_000,
      'La création de l’abonnement push a expiré.'
    );

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    let response: Response;
    try {
      response = await fetch('/api/notifications/push/subscribe', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, subscription }),
        signal: controller.signal,
      });
    } finally {
      window.clearTimeout(timeout);
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { error?: string };
      return {
        ok: false,
        reason: 'server',
        message: body.error || `L’enregistrement côté serveur a échoué (HTTP ${response.status}).`,
      };
    }
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Impossible de terminer l’activation des notifications.';
    const reason = message.includes('service') || message.includes('démarrer')
      ? 'service-worker'
      : 'subscription';
    return { ok: false, reason, message };
  }
}

/** Inscrit un appareil sans redemander la permission déjà obtenue par le clic utilisateur. */
export function registerPushNotifications(userId: string): Promise<PushRegistrationResult> {
  const pending = pendingRegistrations.get(userId);
  if (pending) return pending;

  const request = registerForUser(userId).finally(() => {
    pendingRegistrations.delete(userId);
  });
  pendingRegistrations.set(userId, request);
  return request;
}
