import { NextRequest,NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { authenticateRequestActive,AuthError } from '@/lib/auth/authenticate';
import { cardDates,cardPayment,validCard } from '@/lib/card-validity';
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
  select:{id:true,cardId:true,cardExpiryDate:true,cardIssuedDate:true,payments:{where:cardPayment(schoolId,school.academicYear),select:{createdAt:true},orderBy:{createdAt:'desc'},take:1}},orderBy:{id:'asc'},take:100});
 if(!page.length)return NextResponse.json({error:'Aucune carte à émettre.'},{status:404});
 const unpaid=page.filter(s=>school.studentCardPriceCdf>0&&(!s.payments.length || (!!s.cardId&&!validCard(s)&&s.payments[0].createdAt.toISOString().slice(0,10)<=s.cardIssuedDate)));
 const eligible=page.filter(s=>!validCard(s)&&!unpaid.includes(s));
 if(action==='generate-single'&&!eligible.length)return NextResponse.json({error:unpaid.length?'Paiement requis.':'Carte déjà émise.'},{status:409});
 const cards=await db.$transaction(eligible.map(s=>db.user.update({where:{id:s.id,schoolId,AND:[{cardId:s.cardId}]},data:{cardId:randomUUID(),...dates},select:{id:true,fullName:true,cardId:true,cardIssuedDate:true,cardExpiryDate:true}})));
 if(cards.length)await db.notification.createMany({data:cards.map(s=>({schoolId,userId:s.id,senderId:auth.userId,title:'Carte scolaire disponible',message:'Votre carte est prête. Retrouvez-la dans votre profil.',metadata:JSON.stringify({logo:'/logo-gradeup.png'})}))});
 return NextResponse.json({success:true,generatedCount:cards.length,skippedUnpaid:unpaid.length,user:action==='generate-single'?cards[0]:undefined});
 }catch(error){return NextResponse.json({error:error instanceof AuthError?error.message:'Impossible de délivrer ces cartes.'},{status:error instanceof AuthError?error.status:500})}
}