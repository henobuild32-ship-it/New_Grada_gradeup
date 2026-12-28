'use client'
import {useState} from 'react'
import {Button} from '@/components/ui/button'
import {useAppStore} from '@/lib/store'
import Papa from 'papaparse'
import {queueOrFetch} from '@/lib/offline-sync'
type Row=Record<string,string>
const columns={number:'Matricule',name:'Nom complet',post:'Post-nom',gender:'Sexe',group:'Classe',email:'Email',birth:'Naissance'}
const norm=(s:string)=>s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g,'')
export function RosterImport(){
 const user=useAppStore(s=>s.user)
 const [rows,set]=useState<Row[]>([]),[map,bind]=useState<Row>({}),[result,show]=useState(''),[ok,approve]=useState(false),[busy,lock]=useState(false)
 if(user?.role!=='ADMIN')return null
 const keys=Object.keys(rows[0]||{})
 function parse(raw:string){
   approve(false);show('');set([])
   try{
    if(!raw.trim())return
    const csv=Papa.parse<Row>(raw.trim(),{header:true,skipEmptyLines:'greedy'});
    const json=raw.trim().startsWith('[')
    if(!json&&csv.errors.length)throw Error()
    const records:Row[]=json?JSON.parse(raw):csv.data;
    if(!records.length||!records.every(r=>r&&typeof r==='object'&&!Array.isArray(r)))throw Error()
    const keys=Object.keys(records[0])
    bind(Object.fromEntries(Object.entries(columns).map(([k,label])=>[k,keys.find(h=>[norm(label),k,...(k==='name'?['nom','fullname']:k==='gender'?['genre']:k==='group'?['class','classname']:[])].includes(norm(h)))||''])))
    set(records)
   }catch{show('Fichier illisible. Vérifiez les colonnes et enregistrez en CSV UTF-8 ou JSON.')}
 }
 function convert(r:Row){
   const o:Row={}
   for(const key of Object.keys(columns))o[key]=String(r[map[key]]??'').trim()
   o.gender=o.gender.toUpperCase().slice(0,1)
   o.birth=o.birth.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1')
   return o
 }
 async function run(apply:boolean){
  lock(true);approve(false)
  try{
   const ids=new Set<string>(),emails=new Set<string>()
   const data=rows.map(convert)
   for(const [i,r] of data.entries()){
    const id=r.number.toLowerCase(),email=r.email.toLowerCase()
    if(!id||!r.name||!r.group||!['M','F'].includes(r.gender)||ids.has(id)||email&&emails.has(email))throw Error('Ligne '+(i+1)+' · valeur obligatoire absente ou doublon.')
    ids.add(id);if(email)emails.add(email)
   }
   let count=0,skipped=0,pending=0
   for(let i=0;i<data.length;i+=100){
    show('Traitement de la ligne '+(i+1)+' sur '+rows.length)
    const options={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({apply,rows:data.slice(i,i+100)})}
    const res=apply?await queueOrFetch('/api/sync/roster',options):await fetch('/api/sync/roster',options)
    if(!res){pending+=data.slice(i,i+100).length;continue}
    const info=await res.json();if(!res.ok)throw Error('Lot à partir de la ligne '+(i+1)+' · '+info.error)
    count+=info.created;skipped+=info.unchanged
   }
   show(count+(apply?' ajout(s)':' à créer')+' · '+skipped+' déjà inscrits · '+pending+' en attente')
   approve(!apply)
  }catch(e){show(e instanceof Error?e.message:'Erreur. Réessayez à la reconnexion.')}finally{lock(false)}
 }
 return <details className="rounded-2xl border p-4">
 <summary className="cursor-pointer font-semibold">Importer une liste d’élèves</summary>
 <p className="my-3 text-sm">Créez d’abord les classes. Importez un CSV UTF-8, un tableau JSON ou collez les colonnes Excel avec leurs titres. Matricule, nom complet, sexe M/F et classe obligatoires. Les identités existantes sont conservées. Utilisez la réinitialisation du mot de passe pour ouvrir un accès individuel.</p>
 <fieldset disabled={busy} className="space-y-3 min-w-0"><input type="file" className="w-full text-sm" accept=".csv,.tsv,.txt,.json" onChange={async e=>{const f=e.target.files?.[0];if(f)parse(await f.text())}}/>
 <textarea className="w-full border rounded-xl p-3" placeholder="Matricule;Nom complet;Post-nom;Sexe;Classe;Email;Naissance" onChange={e=>parse(e.target.value)}/>
 {!!rows.length&&<><div className="grid gap-2 sm:grid-cols-2">{Object.entries(columns).map(([k,label])=><label key={k} className="min-w-0 text-sm">{label}<select value={map[k]} className="border p-2 rounded-lg w-full bg-background" onChange={e=>{bind({...map,[k]:e.target.value});approve(false);show('')}}><option value="">Non associé</option>{keys.map(h=><option key={h}>{h}</option>)}</select></label>)}</div>
 <p className="text-sm">{rows.length} lignes · aperçu</p>
 {rows.slice(0,3).map((r,i)=><p className="break-words text-sm" key={i}>{Object.values(convert(r)).filter(Boolean).join(' · ')}</p>)}
 <div className="flex gap-2 flex-wrap"><Button variant="outline" onClick={()=>void run(false)}>Vérifier la liste</Button><Button disabled={!ok} onClick={()=>void run(true)}>Confirmer l’import</Button></div></>}
 </fieldset><p role="status" className="text-sm mt-2">{result}</p></details>
}
