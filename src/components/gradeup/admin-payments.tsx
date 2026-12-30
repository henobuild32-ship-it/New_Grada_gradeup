'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import {Check,ChevronDown,ChevronRight,CloudOff,Download,Filter,Plus,ReceiptText,Search,Share2,Wallet,X} from 'lucide-react';
import {toast} from 'sonner';
import {useAppStore} from '@/lib/store';
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {methods,money,receiptPdf} from './cashier-receipt';

interface StudentItem {
  id:string;
  fullName:string;
  matricule?:string;
  classEnrollments?:Array<{class:{id:string;name:string}}>;
}
interface PaymentItem {
  id:string;
  studentId:string;
  student?:StudentItem;
  amount:number;
  currency?:string;
  status:string;
  month:string;
  method:string;
  receiptNumber?:string|null;
  academicYear?:string;
  createdAt:string;
  linkedInstallment?:boolean;
}

const labels:Record<string,string>={paid:'Payé',pending:'En attente',late:'En retard',overdue:'En retard',cancelled:'Annulé'};
const colors:Record<string,string>={
  paid:'bg-emerald-50 text-emerald-800',pending:'bg-amber-50 text-amber-900',
  late:'bg-rose-50 text-rose-800',overdue:'bg-rose-50 text-rose-800',cancelled:'bg-slate-100 text-slate-600'
};
const input='mt-1 block h-12 w-full min-w-0 max-w-full rounded-xl border bg-background px-3 text-base outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20';
const action='inline-flex min-h-11! min-w-0 items-center justify-center gap-2 rounded-xl border bg-background px-3 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0';
const primary='inline-flex min-h-12! w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50';
const panel='fixed inset-x-0 bottom-0 top-auto grid max-h-[94dvh] w-full max-w-full translate-x-0 translate-y-0 gap-0 overflow-y-auto overscroll-contain rounded-t-3xl rounded-b-none bg-background p-0 [overflow-wrap:anywhere] sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:max-h-[90dvh] sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl [&>*]:min-w-0';
const groupOf=(s?:StudentItem)=>s?.classEnrollments?.[0]?.class.name||'Sans classe';
const fold=(s:string)=>s.toLocaleLowerCase('fr').normalize('NFD').replace(/\p{M}/gu,'');
const dateOf=(p:PaymentItem)=>new Date(p.createdAt).toLocaleDateString('fr-FR',{day:'numeric',month:'short',year:'numeric'});
const stateOf=(p:PaymentItem)=>p.status==='overdue'?'late':p.status;

export default function AdminPayments(){
  const user=useAppStore(s=>s.user);
  const navigate=useAppStore(s=>s.setCurrentPage);
  const schoolCurrency=user?.school?.currency==='CDF'?'CDF':'USD';
  const [payments,setPayments]=useState<PaymentItem[]>([]);
  const [students,setStudents]=useState<StudentItem[]>([]);
  const [classes,setClasses]=useState<Array<{id:string;name:string}>>([]);
  const [loading,setLoading]=useState(true);
  const [loadError,setLoadError]=useState('');
  const [search,setSearch]=useState('');
  const [filters,setFilters]=useState(false);
  const [group,setGroup]=useState('');
  const [period,setPeriod]=useState('');
  const [status,setStatus]=useState('');
  const [limit,setLimit]=useState(20);
  const [dialogOpen,setDialogOpen]=useState(false);
  const [student,setStudent]=useState<StudentItem>();
  const [query,setQuery]=useState('');
  const [studentError,setStudentError]=useState('');
  const [looking,setLooking]=useState(false);
  const [detail,setDetail]=useState<PaymentItem>();
  const [problem,setProblem]=useState('');
  const [submitting,setSubmitting]=useState(false);
  const [receiptActionId,setReceiptActionId]=useState<string|null>(null);
  const key=useRef('');
  const sending=useRef(false);
  const current=useRef<AbortController|null>(null);
  const [online,setOnline]=useState(true);

  const fetchPayments=useCallback(async()=>{
    if(!user?.schoolId)return;
    current.current?.abort();
    const request=new AbortController();
    current.current=request;
    setLoading(true);
    setLoadError('');
    try{
      const res=await fetch('/api/payments?schoolId='+encodeURIComponent(user.schoolId),{signal:request.signal,cache:'no-store'});
      const data=await res.json();
      if(!res.ok)throw new Error(data.error);
      if(!request.signal.aborted)setPayments(data.payments);
    }catch{
      if(!request.signal.aborted)setLoadError('Impossible d’actualiser le journal des paiements.');
    }finally{if(!request.signal.aborted)setLoading(false);}
  },[user?.schoolId]);

  useEffect(()=>{
    function update(){
      setOnline(navigator.onLine);
      if(navigator.onLine)void fetchPayments();
      else setLoading(false);
    }
    update();
    window.addEventListener('online',update);
    window.addEventListener('offline',update);
    return ()=>{
      window.removeEventListener('online',update);
      window.removeEventListener('offline',update);
      current.current?.abort();
    };
  },[fetchPayments]);

  useEffect(()=>{
    if(!user?.schoolId||!online)return;
    const controller=new AbortController();
    void fetch('/api/classes?scope=payment-filter&schoolId='+encodeURIComponent(user.schoolId),{signal:controller.signal})
      .then(r=>r.json()).then(data=>setClasses(data.classes||[])).catch(()=>{});
    return ()=>controller.abort();
  },[user?.schoolId,online]);

  useEffect(()=>{
    if(!dialogOpen||student||!user?.schoolId)return;
    const controller=new AbortController();
    const params=new URLSearchParams({schoolId:user.schoolId,role:'STUDENT',search:query.trim(),cashierSearch:'1'});
    setLooking(true);
    setStudentError('');
    const timer=setTimeout(async()=>{
      try{
        const res=await fetch('/api/users?'+params,{signal:controller.signal});
        if(!res.ok)throw new Error();
        const data=await res.json();
        if(!controller.signal.aborted)setStudents(data.users);
      }catch{
        if(!controller.signal.aborted)setStudentError('Liste indisponible. Vérifiez la connexion et relancez votre recherche.');
      }finally{if(!controller.signal.aborted)setLooking(false);}
    },query?200:0);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[dialogOpen,student,user?.schoolId,query]);

  function start(){
    key.current=crypto.randomUUID();
    setStudent(undefined);
    setQuery('');
    setStudents([]);
    setProblem('');
    setDialogOpen(true);
  }

  async function save(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!student||sending.current)return;
    const data=new FormData(e.currentTarget);
    const payload={studentId:student.id,amount:Number(data.get('amount')),month:String(data.get('month')||'').trim(),
      currency:data.get('currency'),status:data.get('status'),method:data.get('method')};
    if(payload.month==='Carte scolaire'){
      setProblem('Utilisez le bouton Carte dans la caisse pour encaisser le tarif officiel.');
      return;
    }
    setProblem('');
    sending.current=true;
    setSubmitting(true);
    try{
      const res=await fetch('/api/payments',{method:'POST',headers:{'Content-Type':'application/json','x-idempotency-key':key.current},body:JSON.stringify(payload)});
      const result=await res.json();
      if(!res.ok)throw new Error(result.error||'Paiement refusé.');
      setDialogOpen(false);
      setDetail({...result.payment,student});
      toast.success(payload.status==='paid'?'Paiement confirmé':'Paiement enregistré');
      void fetchPayments();
    }catch(err){
      setProblem(err instanceof Error&&!(err instanceof TypeError)?err.message:'Envoi non confirmé. Réessayez ici après reconnexion.');
    }finally{sending.current=false;setSubmitting(false);}
  }

  async function updateStatus(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!detail||sending.current)return;
    const next=String(new FormData(event.currentTarget).get('status'));
    if(next===stateOf(detail)){setProblem('Choisissez un statut différent.');return;}
    sending.current=true;
    setSubmitting(true);
    setProblem('');
    try{
      const res=await fetch('/api/payments/'+detail.id,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:next})});
      const data=await res.json();
      if(!res.ok)throw new Error(data.error||'Modification refusée.');
      setDetail({...detail,status:data.payment.status});
      if(user?.schoolId && next!=='paid'){
        const url='gradeup-receipt:'+user.schoolId+':'+detail.id;
        setOfflineReceipts(old=>old.filter(file=>file.url!==url));
        void import('@/lib/offline/db').then(({getLocalDB})=>getLocalDB().offlineFiles.delete(url)).catch(()=>{
          toast.error('Impossible de retirer la copie du reçu hors ligne.');
        });
      }
      toast.success('Statut mis à jour');
      void fetchPayments();
    }catch(err){setProblem(err instanceof Error?err.message:'Modification refusée.');}
    finally{sending.current=false;setSubmitting(false);}
  }

  const [offlineReceipts, setOfflineReceipts] = useState<Array<{ url: string; fileName?: string | null; blob: Blob; size: number; downloadedAt: number; schoolId: string }>>([]);

  const loadOfflineReceipts = useCallback(async () => {
    if (!user?.schoolId) return;
    try {
      const { getLocalDB } = await import('@/lib/offline/db');
      const files = await getLocalDB().offlineFiles.where('schoolId').equals(user.schoolId).toArray();
      setOfflineReceipts(files.filter((file) => file.url.startsWith(`gradeup-receipt:${user.schoolId}:`)));
    } catch {
      setOfflineReceipts([]);
    }
  }, [user?.schoolId]);

  useEffect(() => { void loadOfflineReceipts(); }, [loadOfflineReceipts]);

  const handleReceipt = async (payment: PaymentItem, mode: 'download' | 'share') => {
    if (payment.status !== 'paid') {
      toast.error('Le reçu officiel est disponible après confirmation du paiement.');
      return;
    }
    if (!payment.receiptNumber) {
      toast.error('Ce paiement ne possède pas de numéro de reçu attribué par le serveur.');
      return;
    }
    if (!user?.schoolId) return;
    setReceiptActionId(payment.id);
    try {
      const { getLocalDB } = await import('@/lib/offline/db');
      const db = getLocalDB();
      const cacheUrl = `gradeup-receipt:${user.schoolId}:${payment.id}`;
      let blob = (await db.offlineFiles.get(cacheUrl))?.blob;
      const fileName = `recu-${payment.receiptNumber}.pdf`;
      if (!blob) {
        blob = await receiptPdf(payment,user.school?.name||'Établissement scolaire',payment.student?.fullName||'—',payment.student?.classEnrollments?.[0]?.class.name||'—',schoolCurrency,user.school?.academicYear||'—');
        await db.offlineFiles.put({ url: cacheUrl, fileName, blob, size: blob.size, downloadedAt: Date.now(), schoolId: user.schoolId });
        await loadOfflineReceipts();
      }

      if (mode === 'share' && typeof navigator !== 'undefined' && navigator.share) {
        const file = new File([blob], fileName, { type: 'application/pdf' });
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({ title: `Reçu ${payment.receiptNumber}`, files: [file] });
          return;
        }
      }
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = fileName;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      toast.success(mode === 'share' ? 'Le partage de fichier n’est pas disponible ici. Le reçu a été téléchargé.' : 'Reçu téléchargé et conservé hors ligne.');
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      toast.error(error instanceof Error ? error.message : 'Impossible de générer le reçu.');
    } finally {
      setReceiptActionId(null);
    }
  };

  const downloadCachedReceipt = async (file: (typeof offlineReceipts)[number]) => {
    const objectUrl = URL.createObjectURL(file.blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = file.fileName || 'recu-gradeup.pdf';
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  };


  const queryText=fold(search.trim());
  const filtered=payments.filter(p=>
    (!group||p.student?.classEnrollments?.some(c=>c.class.id===group))&&
    (!period||p.month===period)&&(!status||status===stateOf(p))&&
    (!queryText||fold([p.student?.fullName,p.student?.matricule,p.receiptNumber,p.month].join(' ')).includes(queryText))
  );
  const periods=Array.from(new Set(payments.map(p=>p.month).filter(Boolean)));
  function totals(kind:string){
    const sums=new Map<string,number>();
    for(const row of filtered){
      if(stateOf(row)!==kind)continue;
      const unit=row.currency||schoolCurrency;
      sums.set(unit,(sums.get(unit)||0)+row.amount);
    }
    return [...sums].map(([unit,amount])=>money(amount,unit)).join(' · ')||'—';
  }
  const count=Number(!!period)+Number(!!group);
  const reset=()=>{setSearch('');setGroup('');setPeriod('');setStatus('');setLimit(20);};
  const receiptActions=(p:PaymentItem)=>(
    <div className="flex min-w-0 flex-wrap gap-2">
      <button type="button" disabled={!!receiptActionId} className={action+' flex-1'} onClick={()=>void handleReceipt(p,'download')}>
        <Download/>{receiptActionId===p.id?'Préparation…':'Reçu PDF'}
      </button>
      <button type="button" disabled={!!receiptActionId} className={action+' flex-1'} onClick={()=>void handleReceipt(p,'share')}><Share2/>Partager</button>
    </div>
  );
  return <section aria-label="Journal des paiements" className="mx-auto w-full min-w-0 max-w-6xl space-y-3 pb-6 [overflow-wrap:anywhere] sm:space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="sr-only text-xl font-bold tracking-tight sm:not-sr-only sm:text-2xl">Journal des paiements</h1>
      <button className={primary+' sm:w-auto sm:px-5'} onClick={()=>online?start():navigate('caisse')}><Plus size={18}/>{online?'Nouveau paiement':'Brouillon en caisse'}</button>
    </header>
    {!online&&<p className="flex items-center gap-2 text-sm"><CloudOff size={18}/>Hors ligne. Les reçus téléchargés restent disponibles.</p>}
    {loadError&&online&&<p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">{loadError} <button onClick={()=>void fetchPayments()} className="min-h-11 font-semibold underline">Réessayer</button></p>}
    {online&&<div className="grid min-w-0 grid-cols-2 gap-3 rounded-2xl bg-slate-950 p-4 text-white sm:grid-cols-[1.2fr_1fr_1fr] sm:p-5">
      <div className="col-span-2 min-w-0 border-b border-white/15 pb-3 sm:col-span-1 sm:border-b-0 sm:pb-0">
        <p className="flex items-center gap-2 text-xs font-medium text-emerald-200"><Wallet size={16}/>Encaissé</p>
        <p className="mt-1 text-xl font-bold tabular-nums">{loading?'…':totals('paid')}</p>
      </div>
      {['pending','late'].map(k=><div key={k} className="min-w-0 sm:border-l sm:border-white/15 sm:pl-4">
        <p className="flex items-center gap-2 text-xs text-slate-200"><span className={'size-2 rounded-full '+(k==='late'?'bg-rose-400':'bg-amber-300')}/>{labels[k]}</p>
        <p className="mt-1 font-semibold tabular-nums">{loading?'…':totals(k)}</p>
      </div>)}
    </div>}
    {!!offlineReceipts.length&&<details className="rounded-xl border bg-card px-3 text-sm">
      <summary className="cursor-pointer py-3 font-semibold">Reçus hors ligne ({offlineReceipts.length})</summary>
      {offlineReceipts.map(f=><div key={f.url} className="flex flex-wrap items-center justify-between gap-2 border-t py-2">
        <span>{f.fileName} · {new Date(f.downloadedAt).toLocaleDateString('fr-FR')}</span>
        <button className={action} onClick={()=>void downloadCachedReceipt(f)}><Download/>Télécharger</button>
      </div>)}
    </details>}
    <div className="space-y-3">
      <div className="flex gap-2">
        <label className="relative min-w-0 flex-1">
          <Search size={18} className="absolute left-3 top-4 text-muted-foreground"/>
          <input type="search" placeholder="Élève ou reçu" aria-label="Rechercher un paiement" className={input+' !mt-0 pl-10'} value={search} onChange={e=>{setSearch(e.target.value);setLimit(20);}}/>
        </label>
        <button className={action} aria-label="Filtres" aria-expanded={filters} onClick={()=>setFilters(!filters)}><Filter/><span className="hidden sm:inline">Filtres</span>{count||null}<ChevronDown className={filters?'rotate-180':''}/></button>
      </div>
      {filters&&<div className="grid min-w-0 gap-2 rounded-2xl border bg-card p-3 text-sm sm:grid-cols-2">
        <label className="min-w-0">Classe<select className={input} value={group} onChange={e=>setGroup(e.target.value)}><option value="">Toutes les classes</option>{classes.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="min-w-0">Motif ou période<select className={input} value={period} onChange={e=>setPeriod(e.target.value)}><option value="">Tous les motifs</option>{periods.map(m=><option key={m}>{m}</option>)}</select></label>
      </div>}
      <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1 min-[350px]:grid-cols-4">
        {['','paid','pending','late'].map(k=><button key={k} aria-pressed={status===k} className={'min-h-11 rounded-lg px-1 text-xs font-semibold sm:text-sm '+(status===k?'bg-background text-foreground shadow-sm':'text-muted-foreground')} onClick={()=>{setStatus(k);setLimit(20);}}>{labels[k]||'Tous'}</button>)}
      </div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Opérations <span className="text-sm font-normal text-muted-foreground">({filtered.length})</span></h2>
      {(search||status||count>0)&&<button onClick={reset} className="flex min-h-11 items-center gap-1 text-sm font-medium"><X size={16}/>Effacer les filtres</button>}
    </div>
    <div className="grid min-w-0 gap-3 md:grid-cols-2">
      {loading?<p role="status">Chargement du journal…</p>:!filtered.length?<div className="col-span-full rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground"><ReceiptText className="mx-auto mb-2"/>{!online?'Journal indisponible hors ligne.':loadError?'Journal indisponible.':'Aucune opération trouvée.'}</div>:
      filtered.slice(0,limit).map(p=><article className="flex min-w-0 flex-col justify-between gap-3 rounded-2xl border bg-card p-3 text-card-foreground sm:p-4" key={p.id}>
        <button className="group grid w-full min-w-0 gap-2 text-left" onClick={()=>{setDetail(p);setProblem('');}}>
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 font-semibold">{p.student?.fullName||'Élève'}</span>
            <ChevronRight size={18} className="shrink-0 text-muted-foreground"/>
          </span>
          <span className="text-xs text-muted-foreground">{groupOf(p.student)} · {dateOf(p)}</span>
          <span className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-lg tabular-nums">{money(p.amount,p.currency||schoolCurrency)}</strong>
            <span className={'rounded-full px-2 py-1 text-xs font-semibold '+colors[p.status]}>{labels[p.status]}</span>
          </span>
          <span className="text-sm">{p.month||'Frais scolaires'} · {methods[p.method]||p.method}</span>
          {p.status==='paid'&&p.receiptNumber&&<span className="text-xs text-muted-foreground">N° {p.receiptNumber}</span>}
        </button>
        {p.status==='paid'&&p.receiptNumber?receiptActions(p):<button className={action} onClick={()=>{setProblem('');setDetail(p);}}>Voir le détail</button>}
      </article>)}
    </div>
    {filtered.length>limit&&<button className={action+' w-full'} onClick={()=>setLimit(n=>n+20)}>Afficher la suite</button>}

    <Dialog open={dialogOpen} onOpenChange={v=>{if(!submitting)setDialogOpen(v);}}>
      <DialogContent className={panel} showCloseButton={!submitting}>
        <DialogHeader className="border-b p-4 pr-12 text-left">
          <DialogTitle>Nouveau paiement</DialogTitle>
          <DialogDescription>{student?'Vérifiez le versement avant de valider.':'Sélectionnez un élève de votre école.'}</DialogDescription>
        </DialogHeader>
        {!student?<div className="grid gap-3 p-4">
          <input type="search" className={input} placeholder="Nom ou matricule" aria-label="Rechercher un élève" value={query} onChange={e=>setQuery(e.target.value)}/>
          <div className="min-h-24 divide-y">
            {looking?<p role="status">Recherche…</p>:studentError?<p role="alert">{studentError}</p>:!students.length?<p>Aucun élève trouvé.</p>:students.map(s=><button key={s.id} onClick={()=>{setStudent(s);setProblem('');}} className="flex min-h-16 w-full items-center justify-between gap-2 py-2 text-left">
              <span className="text-sm"><strong>{s.fullName}</strong><span className="block text-xs text-muted-foreground">{groupOf(s)} · {s.matricule||'Sans matricule'}</span></span><ChevronRight size={18} className="shrink-0"/>
            </button>)}
            {students.length===20&&<p className="py-3 text-xs text-muted-foreground">Affichage des 20 premiers élèves. Précisez votre recherche.</p>}
          </div>
        </div>:<form onSubmit={save} className="grid gap-3 p-4 text-sm [&>*]:min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-1 rounded-xl bg-muted px-3 py-2">
            <div><strong>{student.fullName}</strong><p className="text-xs">{groupOf(student)} · {student.matricule}</p></div>
            <button type="button" className="min-h-11 font-medium underline" disabled={submitting} onClick={()=>setStudent(undefined)}>Changer</button>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
            <label className="min-w-0">Montant<input name="amount" id="pay-amount" required type="number" min="0.01" max="10000000" step="0.01" inputMode="decimal" placeholder="0,00" className={input}/></label>
            <label>Devise<select name="currency" className={input} defaultValue={schoolCurrency}><option value="CDF">FC</option><option value="USD">USD</option></select></label>
          </div>
          <label>Motif ou période (facultatif)<input name="month" maxLength={40} className={input} placeholder="Ex. Septembre"/></label>
          <label>Mode de paiement<select name="method" className={input}>{Object.entries(methods).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
          <label>Statut<select name="status" className={input} defaultValue="pending"><option value="pending">En attente</option><option value="paid">Payé</option><option value="late">En retard</option></select></label>
          {problem&&<p role="alert" className="text-red-700">{problem}</p>}
          <button disabled={!online||submitting} className={primary}><Check size={18}/>{submitting?'Enregistrement…':'Enregistrer le paiement'}</button>
          <button type="button" className={action} disabled={submitting} onClick={()=>setDialogOpen(false)}>Annuler</button>
        </form>}
      </DialogContent>
    </Dialog>
    <Dialog open={!!detail} onOpenChange={v=>{if(!v&&!submitting)setDetail(undefined);}}>
      <DialogContent className={panel} showCloseButton={!submitting}>
        <DialogHeader className="border-b p-4 pr-12 text-left">
          <DialogTitle>{detail?.student?.fullName||'Détail du paiement'}</DialogTitle>
          <DialogDescription>{groupOf(detail?.student)} · {detail&&dateOf(detail)}</DialogDescription>
        </DialogHeader>
        {detail&&<div className="grid gap-4 p-4 text-sm">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-xl">{money(detail.amount,detail.currency||schoolCurrency)}</strong>
              <span className={'rounded-full px-2 py-1 text-xs font-semibold '+colors[detail.status]}>{labels[detail.status]}</span>
            </div>
            <p>{detail.month||'Frais scolaires'} · {methods[detail.method]||detail.method}</p>
            {detail.status==='paid'&&detail.receiptNumber&&<p>N° {detail.receiptNumber}</p>}
          </div>
          {detail.status==='paid'&&detail.receiptNumber&&receiptActions(detail)}
          {detail.month!=='Carte scolaire'&&!detail.linkedInstallment&&online&&<form key={detail.status} onSubmit={updateStatus} className="grid gap-3 border-t pt-3">
            <label>Statut du paiement<select className={input} name="status" defaultValue={stateOf(detail)}>
              {detail.status==='cancelled'&&<option value="cancelled">Annulé</option>}
              <option value="pending">En attente</option><option value="paid">Payé</option><option value="late">En retard</option>
            </select></label>
            <button className={primary} disabled={submitting}>Confirmer le changement</button>
          </form>}
          {problem&&<p role="alert" className="text-red-700">{problem}</p>}
          <button className={action} disabled={submitting} onClick={()=>setDetail(undefined)}>Fermer</button>
        </div>}
      </DialogContent>
    </Dialog>
  </section>;
}
