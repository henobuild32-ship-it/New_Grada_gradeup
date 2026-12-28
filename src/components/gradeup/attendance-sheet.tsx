'use client'
import {useEffect,useState} from 'react'
import {Button} from '@/components/ui/button'
import {toast} from 'sonner'
export type Sheet={school:string;group:string;year:string;teacher:string;subject:string;date:string;rows:{name:string;gender:string;number:string;status:string}[]}
const labels:Record<string,string>={present:'Présent',absent:'Absent',late:'Retard',justified:'Justifié',pending:'Non pointé'}
export async function printSheet(s:Sheet,print=false){
 const tab=print?window.open('','_blank'):null;
 try{
 const {jsPDF}=await import('jspdf')
 const doc=new jsPDF({unit:'mm',format:'a4'})
 let y=0;
 const header=()=>{
 doc.setFont('helvetica','bold');doc.setFontSize(16);doc.text('Feuille de présence',14,18)
 doc.setFontSize(10);doc.text(s.date,195,18,{align:'right'})
 doc.setFont('helvetica','normal')
 const info=doc.splitTextToSize([s.school,s.year].join('   ·   ')+'\nClasse  '+s.group+'\nCours  '+s.subject+'    /    Professeur  '+s.teacher,180)
 doc.text(info,14,27);y=32+info.length*4.4
 doc.setFillColor(24,24,24);doc.rect(14,y,182,9,'F');doc.setTextColor(255)
 ;['N°','Nom complet','Sexe','Matricule','Présence'].forEach((v,i)=>doc.text(v,[17,29,109,125,164][i],y+6))
 doc.setTextColor(20);y+=9
 }
 header()
 s.rows.forEach((row,i)=>{
 const name=doc.splitTextToSize(row.name,77),num=doc.splitTextToSize(row.number||'—',36),h=Math.max(name.length,num.length)*4.5+5
 if(y+h>266){doc.addPage();header()}
 if(i%2===0){doc.setFillColor(244,244,244);doc.rect(14,y,182,h,'F')}
 doc.text(String(i+1),17,y+6);doc.text(name,29,y+6);doc.text(row.gender||'—',111,y+6);doc.text(num,125,y+6);doc.text(labels[row.status]||row.status,164,y+6);y+=h
 })
 const totals=Object.entries(labels).map(([k,v])=>[v,s.rows.filter(r=>r.status===k).length]).filter(([,n])=>n).map(([v,n])=>v+' '+n).join('   /   ')
 doc.setFontSize(9);doc.text('Effectif '+s.rows.length+'    •    '+totals,14,y+7);doc.text('Visa du professeur                                          Visa de la direction',14,y+18)
 const pages=doc.getNumberOfPages()
 for(let i=1;i<=pages;i++){doc.setPage(i);doc.text('GradeUp     /     '+i+' sur '+pages,195,291,{align:'right'})}
 if(print&&tab){doc.autoPrint();const url=URL.createObjectURL(doc.output('blob'));tab.location.href=url;setTimeout(()=>URL.revokeObjectURL(url),120000)}
 else doc.save('Presences-'+s.group.replace(/[^a-zA-Z0-9]/g,'-')+'-'+s.date+'.pdf')
 }catch{tab?.close();toast.error('PDF indisponible. Vérifiez le chargement des données.')}
}
export function ReceivedSheets(){
 const [reports,set]=useState<(Omit<Sheet,'rows'>&{id:string})[]>([]),[more,setMore]=useState(false)
 async function load(cursor=''){
  const res=await fetch('/api/attendance/reports?cursor='+cursor);if(!res.ok)return
  const data=await res.json();set(old=>cursor?[...old,...data.reports]:data.reports);setMore(data.more)
 }
 useEffect(()=>{void load();const on=()=>void load();window.addEventListener('focus',on);return()=>window.removeEventListener('focus',on)},[])
 return <details className="rounded-xl border p-4 my-3"><summary className="cursor-pointer font-semibold">Feuilles de présence reçues</summary>
 <Button className="my-2" variant="outline" onClick={()=>void load()}>Actualiser</Button>
 {!reports.length&&<p>Aucune feuille reçue.</p>}
 {reports.map(r=><div key={r.id} className="border-t py-2 flex items-center justify-between flex-wrap gap-2"><div><strong>{r.group}</strong><p className="text-sm">{r.teacher} · {r.subject} · {r.date}</p></div>
 <Button onClick={async()=>{try{const res=await fetch('/api/attendance/reports?id='+r.id);if(!res.ok)throw Error();await printSheet(await res.json())}catch{toast.error('Feuille indisponible.')}}}>Télécharger le PDF</Button></div>)}
 {more&&<Button onClick={()=>void load(reports[reports.length-1].id)}>Voir la suite</Button>}</details>
}
