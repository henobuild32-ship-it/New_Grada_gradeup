'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { CloudOff, RefreshCw, Wifi, AlertTriangle, ArrowUpRight } from 'lucide-react';
import { useSyncStore } from '@/lib/sync/engine';
import { useAppStore } from '@/lib/store';
import { useOutboxCount } from '@/lib/offline/hooks';
import { OUTBOX_EVENTS } from '@/lib/offline/outbox';

/**
 * Indicateur global de synchronisation + déclencheur du moteur.
 *
 * États affichés : En ligne / Hors ligne / Synchronisation en cours /
 * N actions en attente / Erreur. Monté une seule fois dans le layout.
 */
export default function OfflineSyncManager() {
  const { online, phase, start, stop, syncNow, lastError, initialSync, initialSyncStartedAt, syncPages, syncRecords, syncCurrentEntity } = useSyncStore();
  const user = useAppStore((state) => state.user);
  const pathname = usePathname();
  const isAppRoute = pathname === '/app';
  const counts = useOutboxCount();
  const [recentlySynced, setRecentlySynced] = useState(false);
  const [expiredInitialSyncAt, setExpiredInitialSyncAt] = useState<number | null>(null);

  // Le site public et les pages d'entrée ne font pas de requêtes protégées.
  useEffect(() => {
    if (!user || !isAppRoute) {
      stop();
      return;
    }
    start();
    const onSynced = () => {
      setRecentlySynced(true);
      window.setTimeout(() => setRecentlySynced(false), 2500);
    };
    window.addEventListener(OUTBOX_EVENTS.synced, onSynced);
    // Message du service worker (Background Sync).
    const onSWMessage = (event: MessageEvent) => {
      if (event.data?.type === 'SYNC_OUTBOX') void syncNow();
    };
    navigator.serviceWorker?.addEventListener('message', onSWMessage);
    return () => {
      window.removeEventListener(OUTBOX_EVENTS.synced, onSynced);
      navigator.serviceWorker?.removeEventListener('message', onSWMessage);
    };
  }, [isAppRoute, start, stop, syncNow, user?.id]);

  // L'écran d'attente ne masque l'application que pendant l'amorçage initial,
  // au maximum dix secondes. Les données locales s'affichent ensuite pendant
  // que le reste continue à se synchroniser en arrière-plan.
  useEffect(() => {
    if (!user || !isAppRoute || !initialSync || phase !== 'syncing' || initialSyncStartedAt === null) return;
    const remainingMs = Math.max(0, initialSyncStartedAt + 10_000 - Date.now());
    const timeout = window.setTimeout(() => setExpiredInitialSyncAt(initialSyncStartedAt), remainingMs);
    return () => window.clearTimeout(timeout);
  }, [initialSync, initialSyncStartedAt, isAppRoute, phase, user?.id]);

  const hasIssue = counts.error > 0 || counts.conflict > 0 || phase === 'error';
  const isSyncing = phase === 'syncing';
  const hasPending = counts.pending > 0;
  const showInitialSyncGate = Boolean(
    user && isAppRoute && initialSync && isSyncing && initialSyncStartedAt !== null && expiredInitialSyncAt !== initialSyncStartedAt,
  );

  if (!user || !isAppRoute) return null;

  // Rien à afficher si en ligne, synchro propre et sans action en attente.
  if (online && !isSyncing && !hasPending && !hasIssue && !recentlySynced) return null;

  let icon = <Wifi className="h-3.5 w-3.5 text-emerald-600" aria-hidden />;
  let label = 'En ligne';
  if (!online) {
    icon = <CloudOff className="h-3.5 w-3.5 text-amber-500" aria-hidden />;
    label = 'Mode hors ligne';
  } else if (hasIssue) {
    icon = <AlertTriangle className="h-3.5 w-3.5 text-red-500" aria-hidden />;
    label = counts.conflict > 0
      ? `${counts.conflict} conflit(s)`
      : counts.error > 0
        ? `${counts.error} erreur(s)`
        : 'Échec de synchronisation';
  } else if (isSyncing || recentlySynced) {
    icon = <RefreshCw className="h-3.5 w-3.5 animate-spin text-blue-500" aria-hidden />;
    label = recentlySynced
      ? 'Synchronisé'
      : initialSync && syncRecords > 0
        ? `${syncRecords.toLocaleString('fr-FR')} données synchronisées`
        : 'Synchronisation…';
  } else if (hasPending) {
    icon = <RefreshCw className="h-3.5 w-3.5 animate-spin text-blue-500" aria-hidden />;
    label = `${counts.pending} action(s) en attente`;
  }

  return (
    <>
      {showInitialSyncGate && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-background/95 px-5 backdrop-blur-sm" role="status" aria-live="polite">
          <div className="w-full max-w-sm rounded-3xl border bg-card p-6 text-center shadow-2xl">
            <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300">
              <RefreshCw className="size-7 animate-spin" aria-hidden />
            </div>
            <h2 className="text-lg font-semibold">Préparation de GradeUp</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Synchronisation initiale des données de votre école…
            </p>
            <div className="mt-5 h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full w-1/3 animate-pulse rounded-full bg-blue-600" />
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              {syncRecords.toLocaleString('fr-FR')} enregistrements · {syncPages} page(s)
              {syncCurrentEntity ? ` · ${syncCurrentEntity}` : ''}
            </p>
            <p className="mt-3 text-xs text-muted-foreground">
              Vous pourrez continuer dans un instant ; le chargement se poursuivra en arrière-plan.
            </p>
          </div>
        </div>
      )}
      <div
        role="status"
        aria-live="polite"
        className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom)+0.5rem)] left-3 z-50 flex max-w-[calc(100vw-1.5rem)] flex-wrap items-center gap-2 rounded-lg border bg-background px-3 py-2 text-xs shadow-lg sm:bottom-3"
      >
        {icon}
        <span title={lastError || undefined}>{label}</span>
        {hasIssue && (
          <Link href="/app?page=sync-center" className="inline-flex min-h-8 items-center gap-1 font-medium text-blue-600 hover:underline">
            Voir <ArrowUpRight className="h-3 w-3" aria-hidden />
          </Link>
        )}
        {!online && (
          <button
            type="button"
            onClick={() => window.open('/offline', '_blank')}
            className="text-[11px] text-muted-foreground hover:underline"
          >
            Aide
          </button>
        )}
      </div>
    </>
  );
}
