'use client';

import {useState,useEffect,useRef,useCallback} from 'react';
import {Button} from '@/components/ui/button';
import {useAppStore} from '@/lib/store';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription} from '@/components/ui/dialog';
import {RefreshCw,Wallet,CreditCard,ReceiptText,BellRing} from 'lucide-react';
import {toast} from 'sonner';
import {methods,money,ReceiptButton,type Receipt} from './cashier-receipt';

interface Balance {
  currency: string;
  due: number;
  paid: number;
  remaining: number;
  coverage: number;
}

interface InstallmentItem {
  feeId: string|null;
  id: string;
  label: string;
  amount: number;
  currency: string;
  dueDate: string;
  status: string;
  isOverdue: boolean;
}

interface StudentTuition {
  id: string;
  fullName: string;
  matricule: string | null;
  parentId: string | null;
  classId: string | null;
  className: string;
  paymentStatus: 'paid' | 'partial' | 'unpaid' | 'overdue' | 'no-fee';
  cardPaid: boolean;
  balances: Balance[];
  fees: Array<{ feeId: string | null; name: string; amount: number; currency: string; dueDate: string }>;
  installments: InstallmentItem[];
  receipts: Receipt[];
}

interface FeeItem {
  id: string;
  classId: string | null;
  name: string;
  amount: number;
  currency: string;
  dueDate: string;
  cycle: string;
  isAnnual: boolean;
}

interface ClassOption { id: string; name: string }

const statusLabels: Record<StudentTuition['paymentStatus'], string> = {
  paid: 'Soldé', partial: 'Paiement partiel', unpaid: 'À payer', overdue: 'En retard', 'no-fee': 'Aucun frais défini',
};


type Action='deadlines'|'plan'|'fee'|'card'|'pay'|'remind'|'receipts'|'success';
const headings:Record<Action,string>={
  deadlines:'Échéances',plan:'Planifier une tranche',fee:'Nouveau barème',card:'Paiement de la carte',
  pay:'Enregistrer un paiement',remind:'Rappeler le parent',receipts:'Reçus',success:'Paiement confirmé',
};
type Props={studentId?:string;onChanged?:()=>void;revision?:number};
const control='mt-1 h-12 w-full min-w-0 max-w-full rounded-xl border bg-background px-3 text-base';
const dateLabel=(date:string)=>date?date.slice(0,10).split('-').reverse().join('/'):'Sans date';

export default function TuitionTracking({studentId,onChanged,revision}:Props) {
  const school=useAppStore(s=>s.user?.school);
  const [students,setStudents]=useState<StudentTuition[]>([]);
  const [fees,setFees]=useState<FeeItem[]>([]);
  const [classes,setClasses]=useState<ClassOption[]>([]);
  const [price,setPrice]=useState(0);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [search,setSearch]=useState('');
  const [status,setStatus]=useState('');
  const [group,setGroup]=useState('');
  const [limit,setLimit]=useState(20);
  const [action,setAction]=useState<Action|null>(null);
  const [student,setStudent]=useState<StudentTuition|null>(null);
  const [tranche,setTranche]=useState<InstallmentItem>();
  const [feeId,setFeeId]=useState('');
  const [receipt,setReceipt]=useState<Receipt>();
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState('');
  const request=useRef<AbortController|null>(null);
  const key=useRef('');
  const submitting=useRef(false);
  const defaultCurrency=school?.currency==='CDF'?'CDF':'USD';

  const refresh=useCallback(async()=>{
    request.current?.abort();
    const controller=new AbortController();
    request.current=controller;
    setLoading(true);
    setError('');
    try{
      const params=new URLSearchParams();
      if(studentId)params.set('studentId',studentId);
      if(search.trim())params.set('search',search.trim());
      if(status)params.set('status',status);
      if(group)params.set('classId',group);
      const res=await fetch('/api/tuition?'+params,{cache:'no-store',signal:controller.signal});
      const data=await res.json();
      if(controller.signal.aborted)return;
      if(!res.ok)throw new Error(data.error||'Suivi indisponible.');
      setStudents(data.students);
      setFees(data.fees);
      setClasses(data.classes);
      setPrice(data.cardPriceCdf);
    }catch(e){
      if(!controller.signal.aborted)setError(e instanceof Error && !(e instanceof TypeError)?e.message:'Connexion nécessaire pour vérifier les soldes.');
    }finally{if(!controller.signal.aborted)setLoading(false);}
  },[studentId,search,status,group]);

  useEffect(()=>{
    const timer=setTimeout(()=>{setLimit(20);void refresh();},search?240:0);
    return ()=>{clearTimeout(timer);request.current?.abort();};
  },[refresh,revision,search]);

  const optionsFor=(s:StudentTuition)=>fees.filter(f=>!f.classId||f.classId===s.classId);
  const unplanned=(s:StudentTuition,f:FeeItem)=>Math.max(0,Number((f.amount-s.installments.filter(t=>t.feeId===f.id).reduce((n,t)=>n+t.amount,0)).toFixed(2)));
  const available=student?optionsFor(student).filter(f=>unplanned(student,f)>0):[];
  const selectedFee=available.find(f=>f.id===feeId);
  const maxAmount=student && selectedFee?unplanned(student,selectedFee):undefined;
  const balance=student?.balances.find(b=>b.remaining>0);
  const plansMissing=student&&!optionsFor(student).length;

  function open(next:Action,pupil:StudentTuition|null=null,item?:InstallmentItem){
    if(submitting.current)return;
    setProblem('');
    setStudent(pupil);
    setTranche(item);
    setReceipt(undefined);
    if(pupil && next==='plan'){
      const options=optionsFor(pupil);
      if(!options.length)next='fee';
      setFeeId(options.find(f=>unplanned(pupil,f)>0)?.id||'');
    }
    key.current=crypto.randomUUID();
    setAction(next);
  }

  async function save(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!action || submitting.current)return;
    const data=new FormData(event.currentTarget);
    const value=(name:string)=>String(data.get(name)??'').trim();
    const card=action==='card';
    const payment=card||action==='pay';
    const amount=Number(value('amount'));
    const currency=value('currency');
    const dueDate=value('date');
    const label=value('label');
    const method=value('method');
    if(!card && label==='Carte scolaire'){setProblem('Utilisez le bouton Carte pour confirmer le tarif de la carte.');return;}
    let path:string;
    let payload:object;
    if(action==='fee'){
      path='/api/fees';
      payload={name:label,amount,currency,dueDate,classId:value('class')||null,cycle:value('cycle'),isAnnual:value('cycle')==='ANNUAL'};
    }else if(!student)return;
    else if(action==='plan' && selectedFee){
      path='/api/fees/'+feeId+'/installments';
      payload={studentId:student.id,feeId,label,amount,currency:selectedFee.currency,dueDate};
    }else if(action==='remind'){
      path='/api/tuition';
      payload={action:'remind-parent',studentId:student.id};
    }else if(payment){
      path='/api/payments';
      payload={studentId:student.id,status:'paid',method,installmentId:tranche?.id,
        amount:card?price:tranche?.amount??amount,currency:card?'CDF':tranche?.currency||currency,
        month:card?'Carte scolaire':label,cardConfirmed:card};
    }else return;
    submitting.current=true;
    setBusy(true);
    setProblem('');
    try{
      const res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json',...(payment?{'x-idempotency-key':key.current}:{})},body:JSON.stringify(payload)});
      const result=await res.json();
      if(!res.ok)throw new Error(result.error||'Opération refusée.');
      if(payment){
        setReceipt(result.payment);
        setAction('success');
        onChanged?.();
      }else if(action==='fee' && student){
        setFeeId(result.fee.id);
        setAction('plan');
        toast.success('Barème créé');
      }else{
        setAction(null);
        toast.success(action==='remind'?'Rappel déposé dans les notifications du parent.':action==='plan'?'Échéance planifiée':'Barème créé');
      }
      if(action!=='remind')await refresh();
    }catch(e){
      setProblem(e instanceof Error && !(e instanceof TypeError)?e.message:'Envoi non confirmé. Vérifiez la connexion, puis réessayez ici.');
    }finally{setBusy(false);submitting.current=false;}
  }

  const form=action==='fee'||action==='pay'||action==='card'||action==='remind'||(action==='plan'&&!!selectedFee);
  const fieldAmount=action==='fee'||action==='plan'||(action==='pay'&&!tranche);
  const button='h-auto min-h-12! min-w-0 whitespace-normal px-2 py-2 text-sm leading-tight';
  return <div className={studentId?'min-w-0':'mx-auto max-w-6xl space-y-4 pb-6'}>
    {!studentId && <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold sm:text-2xl">Frais scolaires</h1>
        <Button variant="outline" className={button} disabled={loading} onClick={()=>void refresh()}><RefreshCw/>Actualiser</Button>
      </div>
      <div className="grid grid-cols-3 gap-1 rounded-2xl bg-slate-950 p-3 text-white sm:p-5">
        {['Élèves','Soldés','En retard'].map((title,i)=><div key={title} className="min-w-0 text-center">
          <p className="text-xs text-slate-300">{title}</p>
          <strong className="text-xl">{loading?'…':i?students.filter(s=>s.paymentStatus===(i===1?'paid':'overdue')).length:students.length}</strong>
        </div>)}
      </div>
      <section className="rounded-2xl border bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm"><strong>Carte scolaire · {price?money(price,'CDF'):'…'}</strong><p className="text-xs text-muted-foreground">Tarif fixé par GradeUp</p></div>
          <Button className={button} variant="outline" onClick={()=>open('fee')} disabled={loading||!!error}>Nouveau barème</Button>
        </div>
        <details className="mt-3 border-t pt-2 text-sm">
          <summary className="cursor-pointer py-2 font-medium">Barèmes des frais ({fees.length})</summary>
          {!fees.length && <p>Aucun barème. Les frais de classe s’appliquent par défaut.</p>}
          {fees.map(f=><div key={f.id} className="flex flex-wrap justify-between gap-2 border-t py-3 [overflow-wrap:anywhere]">
            <div>{f.name}<p className="text-xs text-muted-foreground">{classes.find(c=>c.id===f.classId)?.name||'Toutes les classes'} · {dateLabel(f.dueDate)} · {({ANNUAL:'Annuel',SEMESTER:'Semestriel',TRIMESTER:'Trimestriel',MONTHLY:'Mensuel'} as Record<string,string>)[f.cycle]||'Général'}</p></div>
            <strong>{money(f.amount,f.currency)}</strong>
          </div>)}
        </details>
      </section>
      <div className="grid min-w-0 gap-2 sm:grid-cols-3">
        <input type="search" aria-label="Rechercher un élève" placeholder="Nom ou matricule" className={control} value={search} onChange={e=>setSearch(e.target.value)}/>
        <select className={control} aria-label="Classe" value={group} onChange={e=>setGroup(e.target.value)}><option value="">Toutes les classes</option>{classes.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select className={control} aria-label="Statut" value={status} onChange={e=>setStatus(e.target.value)}><option value="">Tous les statuts</option>{Object.entries(statusLabels).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select>
      </div>
    </>}
    {error?<div role="alert" className="rounded-xl border p-3 text-sm">{error} <Button variant="link" onClick={()=>void refresh()}>Réessayer</Button></div>:
    loading&&!students.length?<p role="status">Chargement des frais…</p>:
    !students.length?<p>Aucun élève trouvé.</p>:
    <div className={studentId?'':'grid min-w-0 gap-4 lg:grid-cols-2'}>
      {students.slice(0,limit).map(s=><article key={s.id} className="min-w-0 space-y-3 rounded-2xl border bg-card p-3 text-card-foreground [overflow-wrap:anywhere] sm:p-5">
        <header className="flex flex-wrap items-start justify-between gap-2">
          <div><h3 className="font-semibold">{s.fullName}</h3><p className="text-xs text-muted-foreground">{s.className} · {s.matricule||'Sans matricule'}</p></div>
          <span className={'rounded-full px-2 py-1 text-xs font-medium '+(s.paymentStatus==='paid'?'bg-emerald-100 text-emerald-900':s.paymentStatus==='overdue'?'bg-red-100 text-red-900':'bg-slate-100 text-slate-800')}>{statusLabels[s.paymentStatus]}</span>
        </header>
        {s.balances.map(b=><div key={b.currency} className="rounded-xl bg-muted p-3 text-sm">
          <p className="flex flex-wrap justify-between gap-1">Reste à payer <strong>{money(b.remaining,b.currency)}</strong></p>
          <div className="my-2 h-1.5 overflow-hidden rounded bg-slate-300"><div className="h-full bg-emerald-600" style={{width:b.coverage+'%'}}/></div>
          <p className="text-xs text-muted-foreground">Reçu {money(b.paid,b.currency)} sur {money(b.due,b.currency)}</p>
        </div>)}
        <div className="grid grid-cols-2 gap-2">
          <Button className={button+' bg-emerald-700 text-white hover:bg-emerald-800'} onClick={()=>open('pay',s)}><Wallet/>Paiement</Button>
          <Button className={button} variant="outline" onClick={()=>open('receipts',s)}><ReceiptText/>Reçus ({s.receipts.length})</Button>
          <Button className={button} variant="outline" onClick={()=>open('deadlines',s)}>Échéances</Button>
          <Button className={button} variant="outline" onClick={()=>open('plan',s)}>Planifier</Button>
          <Button className={button+' col-span-2 border-emerald-200 bg-emerald-50 text-emerald-900'} variant="outline" onClick={()=>open(s.cardPaid?'receipts':'card',s)}><CreditCard/>{s.cardPaid?'Carte payée · Voir le reçu':'Carte · '+money(price,'CDF')}</Button>
          {s.parentId && s.paymentStatus!=='paid' && s.balances.length>0 && <Button className={button+' col-span-2'} variant="outline" onClick={()=>open('remind',s)}><BellRing/>Rappeler le parent</Button>}
        </div>
        {!s.parentId && <p className="text-xs text-muted-foreground">Rappel indisponible, aucun parent lié.</p>}
      </article>)}
      {students.length>limit && <Button className={button+' col-span-full'} variant="outline" onClick={()=>setLimit(n=>n+20)}>Afficher plus d’élèves</Button>}
    </div>}

    <Dialog open={!!action} onOpenChange={v=>{if(!v&&!submitting.current)setAction(null);}}>
      {action && <DialogContent className="inset-x-0 bottom-0 top-auto max-h-[94dvh] max-w-full translate-x-0 translate-y-0 overflow-y-auto overscroll-contain rounded-t-3xl rounded-b-none p-4 [overflow-wrap:anywhere] sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl [&>*]:min-w-0">
        <DialogHeader className="pr-6 text-left">
          <DialogTitle>{headings[action]}</DialogTitle>
          <DialogDescription>{student?[student.fullName,student.className,student.matricule].filter(Boolean).join(' · '):'Définissez les frais pour une classe ou toute l’école.'}</DialogDescription>
        </DialogHeader>
        <form key={action} onSubmit={save} className="grid min-w-0 gap-3 text-sm [&>*]:min-w-0">
          {action==='card'&&student&&<div className="rounded-xl bg-emerald-50 p-4 text-emerald-950">
            <strong className="text-2xl">{money(price,'CDF')}</strong>
            <p className="mt-2">Confirmez-vous avoir reçu ce montant pour la carte scolaire de <b>{student.fullName}</b> ?</p>
            <p className="mt-2 text-xs">Tarif fixe GradeUp. Confirmez uniquement après réception des fonds.</p>
          </div>}
          {action==='remind'&&student&&<div className="space-y-2">
            <p>Envoyer au parent de {student.fullName} une notification GradeUp lui demandant de consulter le solde scolaire ?</p>
            <strong className="block">Reste dû · {student.balances.filter(b=>b.remaining>0).map(b=>money(b.remaining,b.currency)).join(' + ')}</strong>
          </div>}
          {action==='deadlines'&&student&&<>
            {!student.fees.length&&<p>Aucun barème pour cet élève. Créez-en un pour planifier une tranche.</p>}
            {student.fees.map((f,i)=><div key={i} className="rounded-lg bg-muted p-3"><strong>{f.name} · {money(f.amount,f.currency)}</strong><p>{dateLabel(f.dueDate)}</p></div>)}
            <h4 className="font-semibold">Tranches prévues</h4>
            {!student.installments.length&&<p>Aucune tranche pour le moment.</p>}
            {student.installments.map(t=><div key={t.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
              <div><b>{t.label} · {money(t.amount,t.currency)}</b><p>{dateLabel(t.dueDate)} {t.isOverdue?'· En retard':''}</p></div>
              {t.status==='PAID'?<span className="text-emerald-700">Payée</span>:<Button type="button" className={button} onClick={()=>open('pay',student,t)}>Payer la tranche</Button>}
            </div>)}
            <Button type="button" className={button} onClick={()=>open('plan',student)}>Planifier une tranche</Button>
          </>}
          {action==='fee'&&<>
            {plansMissing&&<p className="rounded-xl bg-muted p-3">Pour planifier une tranche, créez d’abord le barème. Il s’appliquera à toute la classe sélectionnée et remplacera ses frais par défaut.</p>}
            <label>Classe<select className={control} name="class" defaultValue={student?.classId||group}>
              <option value="">Toutes les classes</option>{classes.filter(c=>!student||c.id===student.classId).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
            </select></label>
            <label>Périodicité<select className={control} name="cycle"><option value="ANNUAL">Annuelle</option><option value="SEMESTER">Semestrielle</option><option value="TRIMESTER">Trimestrielle</option><option value="MONTHLY">Mensuelle</option></select></label>
          </>}
          {action==='plan'&&<>
            {available.length?<label>Barème<select className={control} value={feeId} onChange={e=>setFeeId(e.target.value)} required>
              {available.map(f=><option key={f.id} value={f.id}>{f.name} · {money(f.amount,f.currency)}</option>)}
            </select></label>:<p>{loading?'Actualisation…':'Toutes les tranches sont déjà planifiées.'}</p>}
            {selectedFee&&<p>Reste à planifier · {money(maxAmount!,selectedFee.currency)}</p>}
          </>}
          {action==='pay'&&tranche&&<strong>{tranche.label} · {money(tranche.amount,tranche.currency)}</strong>}
          {fieldAmount&&form&&<>
            <label>{action==='pay'?'Motif ou période (facultatif)':'Libellé'}<input className={control} name="label" required={action!=='pay'} minLength={action==='pay'?1:2} maxLength={action==='pay'?40:120}/></label>
            <label>Montant<input key={feeId} className={control} name="amount" type="number" required min="0.01" step="0.01" max={action==='plan'?maxAmount:10000000} inputMode="decimal" placeholder="0,00"/></label>
            {action!=='plan'&&<label>Devise<select className={control} name="currency" defaultValue={action==='pay'?balance?.currency||defaultCurrency:defaultCurrency}><option value="CDF">Franc congolais (FC)</option><option value="USD">Dollar américain (USD)</option></select></label>}
            {action!=='pay'&&<label>Date d’échéance<input className={control} name="date" required={action==='plan'} type="date"/></label>}
          </>}
          {(action==='card'||action==='pay')&&<label>Mode de paiement<select className={control} name="method">{Object.entries(methods).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>}
          {student&&(action==='receipts'||action==='success')&&<>
            {action==='success'&&receipt?.month==='Carte scolaire'&&<p>L’administration peut désormais émettre la carte.</p>}
            {!receipt&&!student.receipts.length&&<p>Aucun paiement confirmé.</p>}
            {(receipt?[receipt]:student.receipts).map(r=><div key={r.id} className="space-y-2 rounded-xl border p-3">
              <strong>{r.month||'Frais scolaires'} · {money(r.amount,r.currency||defaultCurrency)}</strong>
              <p className="text-xs text-muted-foreground">{r.receiptNumber||'Sans numéro de reçu'} · {dateLabel(r.createdAt||'')}</p>
              <ReceiptButton payment={r} student={student.fullName} group={student.className}/>
            </div>)}
          </>}
          {problem&&<p role="alert" className="text-red-700">{problem}</p>}
          <div className="grid gap-2">
            {form&&<Button type="submit" disabled={busy} className={button+' bg-emerald-700 text-white hover:bg-emerald-800'}>{busy?'Enregistrement…':action==='remind'?'Envoyer le rappel':action==='plan'?'Planifier la tranche':action==='fee'?'Créer le barème':action==='card'?'Confirmer la réception de '+money(price,'CDF'):'Confirmer le paiement'}</Button>}
            <Button type="button" variant="outline" className={button} disabled={busy} onClick={()=>setAction(null)}>{form?'Annuler':'Fermer'}</Button>
          </div>
        </form>
      </DialogContent>}
    </Dialog>
  </div>;
}
