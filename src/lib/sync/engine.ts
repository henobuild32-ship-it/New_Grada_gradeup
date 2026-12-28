import { create } from 'zustand';
import { getLocalDB } from '@/lib/offline/db';
import { flushOutbox, listActions, OUTBOX_EVENTS } from '@/lib/offline/outbox';
import { applyRemoteList } from '@/lib/offline/repository';
import { useAppStore } from '@/lib/store';
import type { EntityName } from '@/lib/offline/db';
import type { OutboxAction } from '@/lib/offline/types';
import { SYNC_PULL_PAGE_SIZE } from './constants';

/**
 * Moteur de synchronisation client.
 *
 * Déclencheurs : au retour du réseau, à l'ouverture, périodiquement,
 * et via Background Sync quand disponible. Pull delta via /api/sync/pull.
 * Realtime (Supabase) pour rafraîchir en ligne.
 */

export type SyncPhase = 'idle' | 'syncing' | 'error';

interface SyncState {
  online: boolean;
  phase: SyncPhase;
  pending: number;
  errors: number;
  conflicts: number;
  lastSyncAt: number | null;
  lastError: string | null;
  initialSync: boolean;
  initialSyncStartedAt: number | null;
  syncPages: number;
  syncRecords: number;
  syncCurrentEntity: string | null;
  start: () => void;
  stop: () => void;
  syncNow: () => Promise<void>;
}

export const useSyncStore = create<SyncState>((set, get) => {
  let timer: number | null = null;
  let started = false;
  let activeTick: Promise<void> | null = null;
  let queuedDuringSync = false;

  function tick(): Promise<void> {
    if (activeTick) return activeTick;
    activeTick = (async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        set({ online: false, phase: 'idle', initialSync: false, initialSyncStartedAt: null });
        return;
      }
      if (!useAppStore.getState().user) {
        // Le site public et l'écran d'entrée ne doivent pas lancer de requêtes
        // protégées ni afficher une fausse erreur de synchronisation.
        set({ phase: 'idle', initialSync: false, initialSyncStartedAt: null, lastError: null });
        return;
      }
      set({
        online: true,
        phase: 'syncing',
        initialSync: false,
        initialSyncStartedAt: null,
        syncPages: 0,
        syncRecords: 0,
        syncCurrentEntity: null,
        lastError: null,
      });
      try {
        const isInitialSync = !(await getCursor());
        set({ initialSync: isInitialSync, initialSyncStartedAt: isInitialSync ? Date.now() : null });
        // 1) Pousser l'outbox.
        await flushOutbox();
        // 2) Tirer le delta serveur.
        await pullDelta((records, entity) => set((state) => ({
          syncPages: state.syncPages + 1,
          syncRecords: state.syncRecords + records,
          syncCurrentEntity: entity,
        })));
        const actions = await listActions();
        const pending = actions.filter((a) => a.status === 'pending' || a.status === 'inflight').length;
        const errors = actions.filter((a) => a.status === 'error').length;
        const conflicts = actions.filter((a) => a.status === 'conflict').length;
        set({
          phase: errors > 0 || conflicts > 0 ? 'error' : 'idle',
          initialSync: false,
          initialSyncStartedAt: null,
          pending,
          errors,
          conflicts,
          lastSyncAt: Date.now(),
          lastError: errors > 0 ? 'Certaines actions ont échoué' : null,
        });
      } catch (e) {
        set({
          phase: 'error',
          initialSync: false,
          initialSyncStartedAt: null,
          lastError: e instanceof Error ? e.message : 'Erreur de synchronisation',
        });
      }
    })().finally(() => {
      activeTick = null;
      if (queuedDuringSync && started && typeof navigator !== 'undefined' && navigator.onLine) {
        queuedDuringSync = false;
        queueMicrotask(() => void tick());
      }
    });
    return activeTick;
  }

  return {
    // NB : `navigator` existe dans Node >= 21 — on teste `window` pour le SSR.
    online: typeof window === 'undefined' ? true : navigator.onLine,
    phase: 'idle',
    pending: 0,
    errors: 0,
    conflicts: 0,
    lastSyncAt: null,
    lastError: null,
    initialSync: false,
    initialSyncStartedAt: null,
    syncPages: 0,
    syncRecords: 0,
    syncCurrentEntity: null,
    start() {
      if (started || typeof window === 'undefined') return;
      started = true;
      const onOnline = () => {
        set({ online: true });
        void tick();
      };
      const onOffline = () => set({ online: false, phase: 'idle' });
      const onQueued = () => {
        void listActions().then((actions) => {
          set({
            pending: actions.filter((a) => a.status === 'pending' || a.status === 'inflight').length,
          });
        });
        if (navigator.onLine) {
          // If a write lands after this tick has already read the outbox, run
          // one more tick immediately instead of leaving it queued for 5 min.
          if (activeTick) queuedDuringSync = true;
          else void tick();
        }
      };
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      window.addEventListener(OUTBOX_EVENTS.queued, onQueued);
      // Le push temps réel couvre les changements habituels. Un contrôle plus
      // espacé évite de relancer plusieurs dizaines de lectures SQL toutes les 30 s.
      timer = window.setInterval(() => void tick(), 5 * 60_000);
      // Premier tick à l'ouverture.
      void tick();
      // Background Sync via le service worker si dispo.
      registerBackgroundSync();
      (get() as SyncState & { _cleanup?: () => void })._cleanup = () => {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
        window.removeEventListener(OUTBOX_EVENTS.queued, onQueued);
        if (timer) window.clearInterval(timer);
      };
    },
    stop() {
      const s = get() as SyncState & { _cleanup?: () => void };
      if (s._cleanup) s._cleanup();
      started = false;
      queuedDuringSync = false;
    },
    async syncNow() {
      await tick();
    },
  };
});

/** Curseur de pull stocké dans syncMeta. */
async function getCursor(): Promise<string | null> {
  const db = getLocalDB();
  const meta = await db.syncMeta.get('pullCursor');
  return (meta?.value as string) ?? null;
}

async function setCursor(cursor: string): Promise<void> {
  const db = getLocalDB();
  await db.syncMeta.put({ key: 'pullCursor', value: cursor });
}

/** Applique le delta serveur à la base locale. */
async function pullDelta(onPageApplied?: (records: number, entity: string) => void): Promise<number> {
  const since = await getCursor();
  let applied = 0;
  let snapshot: string | null = null;

  const fetchPage = async (params: URLSearchParams) => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 45_000);
    let res: Response;
    try {
      res = await fetch(`/api/sync/pull?${params.toString()}`, {
        credentials: 'include',
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) throw new Error('La synchronisation dépasse 45 secondes. Réessayez après le chargement initial.');
      throw error;
    } finally {
      window.clearTimeout(timeout);
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(data.error || `La synchronisation a échoué (HTTP ${res.status}).`);
    }
    return await res.json() as {
      cursor?: string | null;
      hasMore?: boolean;
      schoolId?: string;
      schoolYearId?: string;
      entityPaging?: boolean;
      hasMoreEntities?: string[];
      entities?: Record<string, Record<string, unknown>[]>;
    };

  };

  const applyEntities = async (data: Awaited<ReturnType<typeof fetchPage>>, entityLabel: string) => {
    if (data.schoolId && typeof data.schoolYearId === 'string') {
      await getLocalDB().syncMeta.put({key: 'gradeup.year.' + data.schoolId, value: data.schoolYearId});
    }
    if (!data.entities) {
      onPageApplied?.(0, entityLabel);
      return;
    }

    // Each module has its own IndexedDB table. Apply a few tables at a time so
    // a large first sync does not wait for 20 sequential bulkGet/bulkPut pairs.
    // Keep concurrency bounded to avoid saturating mobile storage.
    const entries = Object.entries(data.entities).filter(
      ([, records]) => Array.isArray(records) && records.length > 0,
    );
    let nextIndex = 0;
    const worker = async () => {
      let count = 0;
      while (nextIndex < entries.length) {
        const [entity, records] = entries[nextIndex++];
        if (!Array.isArray(records)) continue;
        const schoolId = String(records[0]?.schoolId ?? '');
        if (!schoolId) continue;
        count += await applyRemoteList(entity as EntityName, records, schoolId);
      }
      return count;
    };

    const workerCount = Math.min(4, entries.length);
    const counts = await Promise.all(Array.from({ length: workerCount }, worker));
    const count = counts.reduce((sum, itemCount) => sum + itemCount, 0);
    applied += count;
    onPageApplied?.(count, entityLabel);
  };

  const firstParams = new URLSearchParams({ offset: '0' });
  if (since) firstParams.set('since', since);
  const firstPage = await fetchPage(firstParams);
  snapshot = firstPage.cursor ?? null;
  await applyEntities(firstPage, 'modules principaux');

  if (firstPage.entityPaging && Array.isArray(firstPage.hasMoreEntities)) {
    const entities = firstPage.hasMoreEntities;
    // Keep four requests in flight, even when one large table owns most of the
    // data. Each lane covers disjoint offsets so large schools do not serialize
    // every page of grades or attendance.
    const laneCount = 1;
    const tasks: Array<{ entity: string; offset: number; lane: number }> = entities.flatMap((entity) =>
      Array.from({ length: laneCount }, (_, lane) => ({
        entity,
        offset: SYNC_PULL_PAGE_SIZE * (lane + 1),
        lane,
      }))
    );
    let nextTaskIndex = 0;
    let failed = false;
    let failureReason: unknown;
    const worker = async () => {
      while (!failed && nextTaskIndex < tasks.length) {
        const task = tasks[nextTaskIndex++];
        try {
          const params = new URLSearchParams({ entity: task.entity, offset: String(task.offset) });
          if (since) params.set('since', since);
          if (snapshot) params.set('snapshot', snapshot);
          const data = await fetchPage(params);
          await applyEntities(data, task.entity);
          if (data.hasMore) {
            const nextOffset = task.offset + SYNC_PULL_PAGE_SIZE * laneCount;
            if (nextOffset <= task.offset) throw new Error('La pagination de synchronisation est bloquée.');
            tasks.push({ ...task, offset: nextOffset });
          }
        } catch (error) {
          failed = true;
          failureReason = error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4,tasks.length) }, () => worker()));
    if (failed) throw failureReason;
  } else {
    // Non-admin views still use the compact multi-entity page response.
    let offset = SYNC_PULL_PAGE_SIZE;
    let hasMore = firstPage.hasMore === true;
    while (hasMore) {
      const params = new URLSearchParams({ offset: String(offset) });
      if (since) params.set('since', since);
      if (snapshot) params.set('snapshot', snapshot);
      const data = await fetchPage(params);
      await applyEntities(data, 'modules du compte');
      hasMore = data.hasMore === true;
      if (hasMore) offset += SYNC_PULL_PAGE_SIZE;
    }
  }
  // Commit only after every page succeeds. If a page fails, retry from the old
  // cursor; applying already received pages is safe because local writes upsert.
  if (snapshot) await setCursor(snapshot);
  return applied;
}

/** Enregistre Background Sync (Chrome) pour pousser la file hors onglet. */
function registerBackgroundSync() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.ready
    .then((reg) => {
      const anyReg = reg as ServiceWorkerRegistration & { sync?: { register: (tag: string) => Promise<void> } };
      if (anyReg.sync?.register) {
        void anyReg.sync.register('gradeup-outbox').catch(() => {
          /* Background Sync non supporté : le tick périodique suffit. */
        });
      }
    })
    .catch(() => {
      /* ignore */
    });
}

/** Demande au service worker de synchroniser (message). */
export function requestSWOutboxSync() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.ready
    .then((reg) => reg.active?.postMessage({ type: 'SYNC_OUTBOX' }))
    .catch(() => {});
}
