'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CloudOff,
  Loader2,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Users,
  Wallet,
  Wifi,
} from 'lucide-react';
import { useAppStore } from '@/lib/store';
import { cacheJson, readCachedJson } from '@/lib/offline-sync';
import { getLocalDB, type PaymentRecord } from '@/lib/offline/db';
import { enqueueAction, flushOutbox, OUTBOX_EVENTS } from '@/lib/offline/outbox';

type Student = {
  id: string;
  fullName: string;
  matricule?: string;
  classEnrollments?: { class: { id: string; name: string; fees?: number | null } }[];
};

type Payment = {
  id: string;
  amount: number;
  status: string;
  method: string;
  currency?: string | null;
  month?: string | null;
  receiptNumber?: string | null;
  createdAt: string;
};

type ApiError = { error?: string };

function cacheKey(userId: string, schoolId: string, kind: string, detail = '') {
  return `cashier:${schoolId}:${userId}:${kind}:${detail}`;
}

async function saveCache<T>(key: string, value: T) {
  try {
    await cacheJson(key, value);
  } catch {
    // Une indisponibilité de stockage local ne doit pas bloquer l'écran en ligne.
  }
}

function formatAmount(value: number, currency?: string | null) {
  const amount = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(value || 0);
  return currency ? `${amount} ${currency}` : amount;
}

function paymentStatus(status: string) {
  if (status === 'paid') return 'Confirmé';
  if (status === 'late' || status === 'overdue') return 'En retard';
  if (status === 'cancelled') return 'Annulé';
  return 'En attente';
}

export default function CashierCaisse() {
  const { user } = useAppStore();
  const [online, setOnline] = useState(true);
  const [search, setSearch] = useState('');
  const [students, setStudents] = useState<Student[]>([]);
  const [selected, setSelected] = useState<Student | null>(null);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [drafts, setDrafts] = useState<PaymentRecord[]>([]);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [loadingPayments, setLoadingPayments] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const paymentsRequest = useRef<AbortController | null>(null);

  const refreshDrafts = useCallback(async () => {
    if (!user?.schoolId || !user.id || typeof indexedDB === 'undefined') return;
    try {
      const records = await getLocalDB().payments
        .where('schoolId')
        .equals(user.schoolId)
        .filter((record) => record.localDraft === true && record.createdByUserId === user.id && record.syncStatus !== 'synced')
        .toArray();
      records.sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''));
      setDrafts(records);
    } catch {
      setDrafts([]);
    }
  }, [user?.id, user?.schoolId]);

  const loadPayments = useCallback(async (studentId: string, signal?: AbortSignal) => {
    if (!user?.schoolId || !user.id) return;
    const url = `/api/payments?studentId=${encodeURIComponent(studentId)}&schoolId=${encodeURIComponent(user.schoolId)}`;
    const key = cacheKey(user.id, user.schoolId, 'payments', studentId);
    setLoadingPayments(true);
    setError('');

    if (!navigator.onLine) {
      const cached = await readCachedJson<{ payments?: Payment[] }>(key);
      if (signal?.aborted) return;
      setPayments(cached?.payments ?? []);
      setError(cached ? '' : 'Cet historique n’a pas encore été chargé sur cet appareil.');
      setLoadingPayments(false);
      return;
    }

    try {
      const response = await fetch(url, { credentials: 'include', cache: 'no-store', signal });
      const data = (await response.json().catch(() => ({}))) as { payments?: Payment[] } & ApiError;
      if (!response.ok) {
        setPayments([]);
        setError(data.error || 'Impossible de charger cet historique.');
        return;
      }
      const result = { payments: data.payments ?? [] };
      setPayments(result.payments);
      await saveCache(key, result);
    } catch {
      if (signal?.aborted) return;
      const cached = await readCachedJson<{ payments?: Payment[] }>(key);
      setPayments(cached?.payments ?? []);
      setError(cached ? '' : 'Impossible de charger les paiements. Réessayez quand le réseau sera disponible.');
    } finally {
      if (!signal?.aborted) setLoadingPayments(false);
    }
  }, [user?.id, user?.schoolId]);

  useEffect(() => {
    const updateOnline = () => setOnline(navigator.onLine);
    updateOnline();
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    return () => {
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
    };
  }, []);

  useEffect(() => {
    if (!user?.schoolId || !user.id) return;
    let active = true;
    const query = search.trim();
    const params = new URLSearchParams({ schoolId: user.schoolId, role: 'STUDENT' });
    if (query) params.set('search', query);
    const url = `/api/users?${params}`;
    const key = cacheKey(user.id, user.schoolId, 'students', query.toLocaleLowerCase());
    const controller = new AbortController();

    const load = async () => {
      setLoadingStudents(true);
      const cached = await readCachedJson<{ users?: Student[] }>(key);
      if (active && cached?.users) setStudents(cached.users);
      if (!navigator.onLine) {
        if (active && !cached) setStudents([]);
        if (active) setLoadingStudents(false);
        return;
      }
      try {
        const response = await fetch(url, { credentials: 'include', cache: 'no-store', signal: controller.signal });
        const data = (await response.json().catch(() => ({}))) as { users?: Student[] } & ApiError;
        if (!response.ok) {
          if (active && (response.status === 401 || response.status === 403)) setStudents([]);
          return;
        }
        const result = { users: data.users ?? [] };
        await saveCache(key, result);
        if (active) setStudents(result.users);
      } catch {
        if (active && !controller.signal.aborted && !cached) setStudents([]);
      } finally {
        if (active) setLoadingStudents(false);
      }
    };

    const timer = window.setTimeout(() => void load(), 180);
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [search, user?.id, user?.schoolId]);

  useEffect(() => {
    void refreshDrafts();
    const onSynced = (event: Event) => {
      const id = (event as CustomEvent<{ clientMutationId?: string }>).detail?.clientMutationId;
      if (id && typeof indexedDB !== 'undefined') {
        void getLocalDB().payments.get(id).then((record) => {
          if (record?.localDraft && record.createdByUserId === user?.id) return getLocalDB().payments.delete(id);
        }).finally(() => {
          void refreshDrafts();
          if (selected) void loadPayments(selected.id);
        });
      } else void refreshDrafts();
    };
    const onQueueChanged = () => void refreshDrafts();
    const onReconnect = () => {
      setOnline(true);
      void refreshDrafts();
      if (selected) void loadPayments(selected.id);
    };
    window.addEventListener(OUTBOX_EVENTS.synced, onSynced);
    window.addEventListener(OUTBOX_EVENTS.failed, onQueueChanged);
    window.addEventListener(OUTBOX_EVENTS.conflict, onQueueChanged);
    window.addEventListener('online', onReconnect);
    return () => {
      window.removeEventListener(OUTBOX_EVENTS.synced, onSynced);
      window.removeEventListener(OUTBOX_EVENTS.failed, onQueueChanged);
      window.removeEventListener(OUTBOX_EVENTS.conflict, onQueueChanged);
      window.removeEventListener('online', onReconnect);
    };
  }, [loadPayments, refreshDrafts, selected, user?.id]);

  function selectStudent(student: Student) {
    paymentsRequest.current?.abort();
    const controller = new AbortController();
    paymentsRequest.current = controller;
    setSelected(student);
    setMessage('');
    void loadPayments(student.id, controller.signal);
  }

  const classInfo = selected?.classEnrollments?.[0]?.class;
  const currency = user?.school?.currency || 'USD';
  const totals = useMemo(() => {
    const sums = new Map<string,number>();
    for(const p of payments) if(p.status==='paid'){
      const unit=p.currency||currency;
      sums.set(unit,(sums.get(unit)||0)+Number(p.amount));
    }
    return [...sums].map(([unit,amount])=>formatAmount(amount,unit)).join(' · ') || formatAmount(0,currency);
  },[payments,currency]);
  const tuition = payments.reduce((sum,p)=>p.status==='paid' && (p.currency||currency)===currency && p.month!=='Carte scolaire' ? sum+Number(p.amount) : sum,0);
  const remaining = Math.max(0,Number(classInfo?.fees||0)-tuition);

  async function savePayment() {
    const parsedAmount = Number(amount);
    if (!selected || !Number.isFinite(parsedAmount) || parsedAmount <= 0 || saving || !user?.schoolId || !user.id) return;
    setSaving(true);
    setError('');
    setMessage('');
    const clientMutationId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const payload = {
      studentId: selected.id,
      amount: parsedAmount,
      status: 'paid',
      method,
      currency,
    };
    const draft: PaymentRecord = {
      id: clientMutationId,
      schoolId: user.schoolId,
      createdByUserId: user.id,
      localDraft: true,
      updatedAt: Date.now(),
      version: 1,
      syncStatus: 'pending',
      deletedAt: null,
      studentId: selected.id,
      amount: parsedAmount,
      status: 'draft',
      method,
      currency,
      createdAt,
    };

    try {
      const db = getLocalDB();
      await db.transaction('rw', db.payments, db.outbox, async () => {
        await db.payments.put(draft);
        await enqueueAction({
          entity: 'payments',
          operation: 'create',
          recordId: clientMutationId,
          payload,
          endpoint: '/api/payments',
          method: 'POST',
          schoolId: user.schoolId,
          role: user.role,
          userId: user.id,
          clientMutationId,
        });
      });
      setAmount('');
      await refreshDrafts();
      setMessage(online
        ? 'Paiement enregistré en attente de confirmation du serveur.'
        : 'Brouillon conservé sur cet appareil. Il sera envoyé automatiquement au retour de la connexion.');
      if (navigator.onLine) {
        void flushOutbox().then(() => {
          void refreshDrafts();
          if (selected) void loadPayments(selected.id);
        });
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Impossible d’enregistrer le brouillon sur cet appareil.');
    } finally {
      setSaving(false);
    }
  }

  async function retryDraft(draft: PaymentRecord) {
    if (draft.createdByUserId !== user?.id) return;
    try {
      const db = getLocalDB();
      await db.outbox.update(draft.id, { status: 'pending', attempts: 0, nextAttemptAt: 0, lastError: null, lastStatus: null });
      await db.payments.update(draft.id, { syncStatus: 'pending', syncError: null });
      await refreshDrafts();
      if (navigator.onLine) void flushOutbox().then(() => refreshDrafts());
    } catch {
      setError('Impossible de relancer ce brouillon.');
    }
  }

  return (
    <main className="min-h-full w-full min-w-0 bg-slate-50 p-3 pb-24 sm:p-5 md:p-8">
      <section className="mx-auto w-full max-w-6xl min-w-0 space-y-4 sm:space-y-5">
        <header className="overflow-hidden rounded-2xl bg-gradient-to-br from-emerald-700 to-teal-800 p-4 text-white shadow-lg sm:rounded-3xl sm:p-7">
          <div className="flex min-w-0 items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-emerald-100 sm:text-sm">Espace caisse</p>
              <h1 className="mt-2 text-xl font-bold leading-tight sm:text-3xl">Enregistrer un paiement</h1>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-emerald-50">Recherchez un élève pour consulter son solde, enregistrer un versement et suivre le reçu.</p>
            </div>
            <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-white/15 sm:size-14 sm:rounded-2xl">
              {online ? <Wifi className="size-5 sm:size-6" aria-hidden /> : <CloudOff className="size-5 sm:size-6" aria-hidden />}
            </div>
          </div>
        </header>

        {!online && (
          <div role="status" className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950 sm:p-4">
            <CloudOff className="mt-0.5 size-5 shrink-0 text-amber-700" aria-hidden />
            <p><strong>Mode hors ligne.</strong> Les brouillons sont gardés sur cet appareil et envoyés automatiquement au retour du réseau. Ils ne comptent dans le solde qu’après confirmation.</p>
          </div>
        )}

        {error && <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800"><AlertCircle className="mt-0.5 size-4 shrink-0" />{error}</div>}
        {message && <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"><CheckCircle2 className="mt-0.5 size-4 shrink-0" />{message}</div>}

        {drafts.length > 0 && (
          <section aria-labelledby="offline-drafts-heading" className="rounded-2xl border border-amber-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 id="offline-drafts-heading" className="font-semibold text-slate-900">Brouillons à synchroniser</h2>
                <p className="mt-1 text-xs text-slate-600">Ces montants ne sont pas encore confirmés ni inclus dans le solde payé.</p>
              </div>
              <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900">{drafts.length} en attente</span>
            </div>
            <ul className="mt-3 divide-y divide-slate-100">
              {drafts.map((draft) => (
                <li key={draft.id} className="flex min-w-0 items-center justify-between gap-3 py-3 first:pt-1 last:pb-0">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-900">
                      {students.find((student) => student.id === draft.studentId)?.fullName || 'Élève'}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">{draft.syncStatus === 'error' ? draft.syncError || 'Échec de synchronisation' : 'En attente de confirmation'}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <strong className="text-sm text-slate-900">{formatAmount(draft.amount, draft.currency)}</strong>
                    {draft.syncStatus === 'error' && <button type="button" onClick={() => void retryDraft(draft)} className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-slate-200 px-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"><RotateCcw className="size-3.5" /> Réessayer</button>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-5">
          <section className="min-w-0 rounded-2xl bg-white p-4 shadow-sm sm:rounded-3xl sm:p-5">
            <label htmlFor="cashier-student-search" className="text-sm font-semibold text-slate-900">Rechercher un élève</label>
            <div className="relative mt-3">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
              <input id="cashier-student-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Nom ou matricule" autoComplete="off" className="h-12 w-full min-w-0 rounded-xl border border-slate-200 bg-white pl-10 pr-3 text-base text-slate-900 outline-none transition focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15" />
            </div>
            <div className="mt-4 flex items-center justify-between gap-2 text-xs text-slate-500" aria-live="polite">
              <span className="inline-flex min-w-0 items-center gap-2"><Users className="size-4 shrink-0" />{loadingStudents ? 'Recherche…' : `${students.length} élève(s)`}</span>
              {online ? <span>Résultats à jour</span> : <span className="inline-flex items-center gap-1"><CloudOff className="size-3.5" />Enregistrés</span>}
            </div>
            <div className="mt-3 max-h-[min(52vh,28rem)] overflow-y-auto overscroll-contain rounded-xl border border-slate-100">
              {students.map((student) => (
                <button key={student.id} type="button" onClick={() => selectStudent(student)} className={`block min-h-14 w-full min-w-0 border-b border-slate-100 p-3 text-left transition last:border-b-0 hover:bg-emerald-50 sm:p-4 ${selected?.id === student.id ? 'bg-emerald-50' : 'bg-white'}`}>
                  <strong className="block truncate text-sm text-slate-900">{student.fullName}</strong>
                  <span className="mt-1 block truncate text-xs text-slate-500">{student.matricule || 'Sans matricule'} · {student.classEnrollments?.[0]?.class.name || 'Classe inconnue'}</span>
                </button>
              ))}
              {!loadingStudents && students.length === 0 && <p className="p-6 text-center text-sm text-slate-500">{online ? 'Aucun élève trouvé.' : 'Aucun élève enregistré pour la recherche.'}</p>}
            </div>
          </section>

          <section className="min-w-0 space-y-4">
            {selected ? <>
              <div className="min-w-0 rounded-2xl bg-white p-4 shadow-sm sm:rounded-3xl sm:p-5">
                <p className="text-xs font-medium text-slate-500">Élève sélectionné</p>
                <h2 className="mt-1 break-words text-lg font-bold text-slate-900 sm:text-xl">{selected.fullName}</h2>
                <p className="truncate text-sm text-slate-500">{classInfo?.name || 'Classe inconnue'}</p>
                <div className="mt-4 grid grid-cols-2 gap-2 sm:gap-3">
                  <div className="min-w-0 rounded-xl bg-emerald-50 p-3 sm:rounded-2xl sm:p-4"><p className="text-xs text-emerald-700">Total confirmé</p><strong className="mt-1 block break-words text-base text-emerald-900 sm:text-lg">{totals}</strong></div>
                  <div className="min-w-0 rounded-xl bg-amber-50 p-3 sm:rounded-2xl sm:p-4"><p className="text-xs text-amber-700">Reste estimé</p><strong className="mt-1 block break-words text-base text-amber-900 sm:text-lg">{formatAmount(remaining, currency)}</strong></div>
                </div>
              </div>

              <div className="min-w-0 rounded-2xl bg-white p-4 shadow-sm sm:rounded-3xl sm:p-5">
                <div className="flex items-center gap-2 font-semibold text-slate-900"><Wallet className="size-5 text-emerald-700" /> Nouveau paiement</div>
                <label htmlFor="cashier-payment-amount" className="mt-4 block text-sm font-medium text-slate-700">Montant ({currency})</label>
                <input id="cashier-payment-amount" type="number" min="0.01" step="0.01" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0,00" className="mt-1 h-12 w-full min-w-0 rounded-xl border border-slate-200 px-3 text-base text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15" />
                <label htmlFor="cashier-payment-method" className="mt-3 block text-sm font-medium text-slate-700">Mode de paiement</label>
                <select id="cashier-payment-method" value={method} onChange={(event) => setMethod(event.target.value)} className="mt-1 h-12 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 text-base text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15"><option value="cash">Espèces</option><option value="mobile">Mobile money</option><option value="virement">Virement bancaire</option><option value="cheque">Chèque</option></select>
                <button type="button" disabled={saving || !Number.isFinite(Number(amount)) || Number(amount) <= 0} onClick={() => void savePayment()} className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 py-3 text-center text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50">
                  {saving ? <Loader2 className="size-4 animate-spin" /> : online ? <Wallet className="size-4" /> : <CloudOff className="size-4" />}
                  {saving ? 'Enregistrement…' : online ? 'Enregistrer le paiement' : 'Enregistrer le brouillon'}
                </button>
              </div>

              <div className="min-w-0 rounded-2xl bg-white p-4 shadow-sm sm:rounded-3xl sm:p-5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 font-semibold text-slate-900"><Receipt className="size-5 text-slate-600" /> Historique récent</div>
                  {loadingPayments && <RefreshCw className="size-4 animate-spin text-slate-400" aria-label="Actualisation de l’historique" />}
                </div>
                <div className="mt-2 divide-y divide-slate-100">
                  {payments.slice(0, 8).map((payment) => (
                    <div key={payment.id} className="flex min-w-0 items-center justify-between gap-3 py-3 text-sm last:pb-0">
                      <div className="min-w-0"><span className="block truncate font-medium text-slate-800">{payment.receiptNumber || payment.month || 'Paiement'}</span><span className="mt-0.5 block text-xs text-slate-500">{payment.method} · {paymentStatus(payment.status)}</span></div>
                      <strong className="shrink-0 text-right text-slate-900">{formatAmount(Number(payment.amount), payment.currency || currency)}</strong>
                    </div>
                  ))}
                  {!loadingPayments && payments.length === 0 && <p className="py-5 text-center text-sm text-slate-500">Aucun paiement enregistré.</p>}
                </div>
              </div>
            </> : <div className="grid min-h-40 place-items-center rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-500 sm:min-h-52 sm:rounded-3xl"><div><Wallet className="mx-auto mb-3 size-7 text-slate-400" /><p>Sélectionnez un élève pour consulter son solde et démarrer.</p></div></div>}
          </section>
        </div>
      </section>
    </main>
  );
}
