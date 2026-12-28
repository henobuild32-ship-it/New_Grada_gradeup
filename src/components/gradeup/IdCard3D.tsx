'use client';
import {useRef,useState} from 'react';
import {QRCodeSVG} from 'qrcode.react';
import {toast} from 'sonner';
import {Button} from '@/components/ui/button';
import {studentName,validCard} from '@/lib/card-validity';
interface CardUser { cardPaymentConfirmed?: boolean;
  id: string;
  fullName: string;
  email?: string;
  postName?: string;
  gender?: string;
  birthDate?: string;
  matricule?: string;
  ine?: string;
  phone?: string;
  parentPhone?: string;
  parentEmail?: string;
  academicYear?: string;
  section?: string;
  photoUrl?: string;
  cardId?: string;
  bloodType?: string;
  nationality?: string;
  tuteur?: string;
  contactTuteur?: string;
  allergies?: string;
  assurance?: string;
  role?: string;
  roleLabel?: string;
  className?: string;
  courseName?: string;
  specialty?: string;
  qualification?: string;
  address?: string;
  cardIssuedDate?: string;
  cardExpiryDate?: string;
}

interface CardSchool {
  name: string;
  logoUrl?: string | null;
  color?: string;
  email?: string;
  province?: string;
  city?: string;
  commune?: string;
  academicYear?: string;
}

interface IdCard3DProps {
  user: CardUser;
  school: CardSchool;
  role: 'STUDENT' | 'TEACHER';
}


function fit(text:string,max:number,px:number){return Math.min(px,max/Math.max(1,text.length*.62))}
function label(d?:string){return d?.slice(0,10).split('-').reverse().join('/')||'—'}
async function imageOf(face:SVGSVGElement){
 const copy=face.cloneNode(true) as SVGSVGElement;
 copy.setAttribute('width','856');copy.setAttribute('height','538.8');
 for(const item of copy.querySelectorAll('image')){
   const src=item.getAttribute('href')||item.getAttributeNS('http://www.w3.org/1999/xlink','href');
   if(!src||src.startsWith('data:'))continue;
   const res=await fetch(src); if(!res.ok)throw Error('Image indisponible');
   const blob=await res.blob();
   const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=reject;reader.readAsDataURL(blob)});
   item.setAttribute('href',data);
 }
 const image=new Image();
 image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(copy));
 await image.decode();
 const canvas=document.createElement('canvas');canvas.width=1712;canvas.height=1078;
 canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);
 return canvas.toDataURL('image/png');
}
export async function cardSheet(root:HTMLElement){
 const {jsPDF}=await import('jspdf');
 const pdf=new jsPDF({unit:'mm',format:'a4',compress:true});
 const faces=root.querySelectorAll<SVGSVGElement>('svg[data-face]');
 if(!faces.length) throw Error('Aucune carte émise');
 for(let i=0;i<faces.length;i++){
  if(i&&i%8===0)pdf.addPage();
  const x=i%2?109:15.4,y=18+Math.floor(i%8/2)*68;
  pdf.addImage(await imageOf(faces[i]),'PNG',x,y,85.6,53.98,undefined,'FAST');
  pdf.setDrawColor(180);pdf.setLineWidth(.1);pdf.rect(x,y,85.6,53.98);
 }
 pdf.autoPrint();pdf.save('GradeUp-cartes-A4.pdf')
}
export default function IdCard3D({user,school,role}:IdCard3DProps){
 const ref=useRef<HTMLDivElement>(null);
 const [back,flip]=useState(false);
 if(role==='STUDENT'&&!user.cardPaymentConfirmed || !validCard(user))return <div className="rounded-xl border border-dashed p-5 text-left"><b>{studentName(user)}</b><p>{role==='STUDENT'&&!user.cardPaymentConfirmed?'Règlement de la carte en attente':user.cardId?'Carte expirée • renouvellement nécessaire':'Carte à émettre'}</p></div>
 const name=studentName(user).toUpperCase(),section=user.className||user.specialty||user.roleLabel||'—';
 const download=async()=>{try{
 const el=ref.current!.querySelector<SVGSVGElement>(back?'[data-face="back"]':'[data-face="front"]')!;
 const link=document.createElement('a');link.href=await imageOf(el);link.download='GradeUp-'+name+'-'+(back?'verso':'recto')+'.png';link.click();
 }catch{toast.error('Vérifiez la photo et le logo avant l’export.')}};
 return <div ref={ref} className="mx-auto w-full max-w-[480px] text-center">
 <div hidden={back}>
 <svg data-face="front" viewBox="0 0 856 539.8" width="100%" fontFamily="Arial,sans-serif" fill="#111" xmlns="http://www.w3.org/2000/svg">
 <rect width="856" height="540" fill="white" stroke="#111" strokeWidth="3"/>
 <path d="M0 0H856V103H0Z" fill="#111"/>
 <text x="34" y="38" fontSize="17" letterSpacing="4" fill="#ddd">CARTE {role==='STUDENT'?'SCOLAIRE':'PROFESSIONNELLE'}</text>
 <text x="34" y="79" fontSize={fit(school.name,780,32)} fill="white" fontWeight="700">{school.name}</text>
 <rect x="34" y="133" width="179" height="228" fill="#eee"/>
 {user.photoUrl?<image href={user.photoUrl} x="34" y="133" width="179" height="228" preserveAspectRatio="xMidYMid slice"/>:<text x="124" y="265" textAnchor="middle" fontWeight="700" fontSize="58">{name.split(' ').map(s=>s[0]).slice(0,2).join('')}</text>}
 <text x="242" y="157" fontSize="17" letterSpacing="3">IDENTITÉ</text>
 <text x="242" y="207" fontSize={fit(name,578,36)} fontWeight="bold">{name}</text>
 <text x="242" y="258" fontSize="17" letterSpacing="2">{role==='STUDENT'?'CLASSE':'DISCIPLINE'}</text>
 <text x="242" y="301" fontSize={fit(section,330,32)} fontWeight="bold">{section}</text>
 <text x="242" y="354" fontSize="22">Sexe · {user.gender||'—'}</text>
 <text x="34" y="410" fontSize="21">Matricule · {user.matricule||'—'}</text>
 <path d="M34 439H557" stroke="#aaa"/>
 <text x="34" y="485" fontSize="24" fontWeight="bold">{school.academicYear||user.academicYear}</text>
 <text x="565" y="485" textAnchor="end" fontSize="20">Fin de validité · {label(user.cardExpiryDate)}</text>
 <g transform="translate(582,244)"><QRCodeSVG size={260} marginSize={4} value={user.cardId!} level="M" /></g>
 </svg></div>
 <div hidden={!back}><svg data-face="back" viewBox="0 0 856 539.8" width="100%" fontFamily="Arial,sans-serif" fill="#111" textAnchor="middle" xmlns="http://www.w3.org/2000/svg">
 <rect width="856" height="540" fill="white" stroke="#111" strokeWidth="3"/>
 <rect x="25" y="25" width="806" height="490" stroke="#222" fill="none"/>
 {school.logoUrl?<image href={school.logoUrl} x="302" y="57" width="252" height="186" preserveAspectRatio="xMidYMid meet"/>:<text x="428" y="177" fontSize="92" fontWeight="bold">{school.name.slice(0,1)}</text>}
 <text x="428" y="294" fontWeight="bold" fontSize={fit(school.name,744,37)}>{school.name}</text>
 <text x="428" y="345" fontSize="23">Carte personnelle • Valable un an à compter du {label(user.cardIssuedDate)}</text>
 <text x="428" y="390" fontSize="21">En cas de perte, merci de la remettre à la direction.</text>
 <text x="428" y="463" fontSize="19" letterSpacing="2">{user.cardId}</text>
 </svg></div>
 <div className="mt-2 flex flex-wrap justify-center gap-2"><Button variant="outline" onClick={()=>flip(!back)}>{back?'Voir le recto':'Voir le verso'}</Button><Button onClick={download}>Télécharger en PNG</Button></div>
 </div>
}
