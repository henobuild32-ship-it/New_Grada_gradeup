'use client';

import {useState} from 'react';
import {Download} from 'lucide-react';
import {toast} from 'sonner';
import {useAppStore} from '@/lib/store';
import {Button} from '@/components/ui/button';

export type Receipt = {
  id:string;
  status:string;
  amount:number;
  currency?:string|null;
  method?:string|null;
  month?:string|null;
  academicYear?:string|null;
  receiptNumber?:string|null;
  createdAt?:string;
};

export const methods:Record<string,string>={cash:'Espèces',mobile:'Mobile Money',virement:'Virement bancaire',cheque:'Chèque'};
export const money=(amount:number,unit:string)=>Number(amount).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g,' ')+' '+(unit==='CDF'?'FC':unit);

export async function receiptPdf(p:Receipt, school:string, pupil:string, group:string, currency:string, year:string){
  if(p.status!=='paid'||!p.receiptNumber) throw new Error('Reçu non confirmé.');
  const {jsPDF}=await import('jspdf');
  const doc=new jsPDF();
  doc.setFillColor(9,65,61).rect(0,0,210,22,'F');
  doc.setTextColor(255).setFontSize(14).text('GradeUp',16,14);
  doc.setFontSize(11).text('Reçu de paiement',194,14,{align:'right'});
  let y=35;
  function line(value:string,bold=false){
    doc.setFont('helvetica',bold?'bold':'normal').setTextColor(24,43,52).setFontSize(bold?14:11);
    const lines=doc.splitTextToSize(value,176);
    doc.text(lines,16,y);
    y+=lines.length*6+4;
  }
  line(school,true);
  line('Reçu n° '+p.receiptNumber);
  line('Élève    '+pupil);
  line('Classe    '+group);
  line('Année scolaire    '+(p.academicYear||year));
  line('Motif    '+(p.month||'Frais scolaires'));
  line('Paiement    '+(methods[p.method||'']||p.method||'—'));
  line('Date    '+(p.createdAt?new Date(p.createdAt).toLocaleDateString('fr-FR'):'—'));
  doc.setDrawColor(195,207,210).line(16,y,194,y);
  y+=12;
  line('Montant reçu    '+money(p.amount,p.currency||currency),true);
  return doc.output('blob');
}

export function ReceiptButton({payment,student,group}:{payment:Receipt;student:string;group:string}){
  const school=useAppStore(s=>s.user?.school);
  const [busy,setBusy]=useState(false);
  if(payment.status!=='paid'||!payment.receiptNumber)return null;
  async function download(){
    setBusy(true);
    try{
      const blob=await receiptPdf(payment,school?.name||'Établissement scolaire',student,group,school?.currency||'USD',school?.academicYear||'—');
      const link=document.createElement('a');
      link.href=URL.createObjectURL(blob);
      link.download='recu-'+payment.receiptNumber+'.pdf';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    }catch{toast.error('Impossible de créer le reçu PDF. Réessayez.');}
    finally{setBusy(false);}
  }
  return <Button type="button" variant="outline" disabled={busy} onClick={download} className="min-h-11"><Download/>{busy?'Préparation…':'Reçu PDF'}</Button>;
}
