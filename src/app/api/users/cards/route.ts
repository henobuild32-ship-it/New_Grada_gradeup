import { NextRequest,NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { authenticateRequestActive,AuthError } from '@/lib/auth/authenticate';
import { cardDates,cardPayment,paidCard,validCard } from '@/lib/card-validity';
import { randomUUID } from 'node:crypto';
export async function POST(request:NextRequest){
 try{
 const auth=await authenticateRequestActive(request);
 const {schoolId,action,classId,userId,ids}=await request.json();
 if(auth.role!=='ADMIN'||schoolId!==auth.schoolId)return NextResponse.json({error:'Accès refusé.'},{status:403});
 if(!['generate-single','generate-class','generate-all'].includes(action)||action==='generate-single'&&!userId||action==='generate-class'&&!classId||ids&&(!Array.isArray(ids)||ids.length>100))return NextResponse.json({error:'Sélection invalide.'},{status:400});
 const school=await db.school.findUniqueOrThrow({where:{id:schoolId}});
 const dates=cardDates();
 const page=await db.user.findMany({where:{schoolId,role:'STUDENT',active:true,deletedAt:null,
  ...(action==='generate-single'?{id:userId}:ids?{id:{in:ids}}:{OR:[{cardId:null},{cardExpiryDate:{lte:dates.cardIssuedDate}}]}),
  ...(action==='generate-class'?{classEnrollments:classId==='UNASSIGNED'?{none:{}}:{some:{classId}}}:{})},
  select:{id:true,cardId:true,cardExpiryDate:true,cardIssuedDate:true,payments:{where:{OR:[cardPayment(schoolId,school.academicYear),{...paidCard(schoolId),cardIssuedDate:{not:null}}]},select:{id:true,cardIssuedDate:true},orderBy:{createdAt:'desc'}}},orderBy:{id:'asc'},take:100});
 if(!page.length)return NextResponse.json({error:'Aucune carte à émettre.'},{status:404});
 const due=page.filter(s=>!validCard(s)||(school.studentCardPriceCdf>0&&!s.payments.some(p=>p.cardIssuedDate===s.cardIssuedDate)));
 const unpaid=due.filter(s=>school.studentCardPriceCdf>0&&!s.payments.some(p=>p.cardIssuedDate===null));
 const eligible=due.filter(s=>!unpaid.includes(s));
 if(action==='generate-single'&&!eligible.length)return NextResponse.json({error:unpaid.length?'Paiement requis.':'Carte déjà émise.'},{status:409});
 const cards=await db.$transaction(async tx=>{
   const issued: Array<{id:string;fullName:string;cardId:string|null;cardIssuedDate:string;cardExpiryDate:string}>=[];
   for(const student of eligible){
     if(school.studentCardPriceCdf>0){
       const claimed=await tx.payment.updateMany({
         where:{...cardPayment(schoolId,school.academicYear),studentId:student.id,id:student.payments.find(p=>p.cardIssuedDate===null)!.id},
         data:{cardIssuedDate:dates.cardIssuedDate}
       });
       if(!claimed.count)continue;
     }
     issued.push(await tx.user.update({
       where:{id:student.id,schoolId,AND:[{cardId:student.cardId}]},
       data:{cardId:randomUUID(),...dates},
       select:{id:true,fullName:true,cardId:true,cardIssuedDate:true,cardExpiryDate:true}
     }));
   }
   return issued;
 });
 if(action==='generate-single'&&!cards.length)return NextResponse.json({error:'Carte déjà traitée. Actualisez la liste.'},{status:409});
 if(cards.length)await db.notification.createMany({data:cards.map(s=>({schoolId,userId:s.id,senderId:auth.userId,title:'Carte scolaire disponible',message:'Votre carte est prête. Retrouvez-la dans votre profil.',metadata:JSON.stringify({logo:'/logo-gradeup.png'})}))});
 return NextResponse.json({success:true,generatedCount:cards.length,skippedUnpaid:unpaid.length,user:action==='generate-single'?cards[0]:undefined});
 }catch(error){return NextResponse.json({error:error instanceof AuthError?error.message:'Impossible de délivrer ces cartes.'},{status:error instanceof AuthError?error.status:500})}
}