import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { authenticateRequestActive, AuthError } from '@/lib/auth/authenticate';
import { auditFromRequest } from '@/lib/api/audit';

function extractCardCode(value: string) {
  const text = value.trim();
  try {
    const url = new URL(text);
    const marker = url.pathname.split('/').filter(Boolean);
    if (marker.length >= 2 && marker[marker.length - 2] === 'carte') return decodeURIComponent(marker[marker.length - 1]);
  } catch { /* QR peut contenir directement le matricule */ }
  return text;
}

import {assertYearOpen} from '@/lib/year-status';
import {validCard,paidCard} from '@/lib/card-validity';

export async function POST(request:NextRequest){
 const error=(error:string,status:number)=>NextResponse.json({error},{status});
 try{
 const auth=await authenticateRequestActive(request);
 const {schoolId,userId}=auth;
 const teaching=auth.role==='TEACHER';
 if(!teaching&&auth.role!=='ADMIN')return error('Pointage non autorisé.',403);
 const body=await request.json();
 const code=extractCardCode(typeof body.code==='string'?body.code:'');
 if(!code||code.length>200)return error('QR invalide.',400);
 const courseId=typeof body.courseId==='string'?body.courseId:'';
 if(teaching&&!courseId)return error('Choisissez un cours.',400);
 const course=courseId?await db.course.findFirst({where:{id:courseId,schoolId,deletedAt:null,...(teaching?{teacherId:userId}:{})}}):null;
 if(courseId&&!course)return error('Cours non attribué.',403);
 const now=new Date();
 const at=typeof body.scannedAt==='number'?new Date(body.scannedAt):now;
 if(!Number.isFinite(at.getTime())||at.getTime()>Date.now()+120000||Date.now()-at.getTime()>7*86400000)return error('Date du pointage hors délai. Vérifiez manuellement cet appel.',422);
 const date=at.toLocaleDateString('sv-SE',{timeZone:'Africa/Kinshasa'});
 const dateKey=new Date(date+'T00:00:00Z');
 try{await assertYearOpen(schoolId)}catch{return error('Année scolaire verrouillée.',403)}
 const person=await db.user.findFirst({where:{cardId:code,schoolId,active:true,deletedAt:null,role:course?'STUDENT':{in:['STUDENT','TEACHER']},
 ...(course?{classEnrollments:{some:{classId:course.classId}}}:{})},select:{id:true,role:true,fullName:true,cardId:true,cardIssuedDate:true,cardExpiryDate:true,school:{select:{academicYear:true,studentCardPriceCdf:true}}}});
 if(!person)return error('Carte inconnue ou hors de cette classe.',404);
 if(!validCard(person,date))return error('Carte expirée ou pas encore valide.',403);
 if(person.role==='STUDENT'&&person.school.studentCardPriceCdf>0&&!await db.payment.count({where:{...paidCard(schoolId),studentId:person.id,cardIssuedDate:person.cardIssuedDate}}))return error('Carte sans règlement confirmé.',403);
 const user={id:person.id,role:person.role,fullName:person.fullName};
 const duplicate=()=>NextResponse.json({duplicate:true,user,error:'Pointage déjà enregistré.'},{status:body.replaySafe?200:409});
 const saved=await db.$transaction(async tx=>{
 const where={userId_date:{userId:user.id,date:dateKey}};
 const daily=await tx.presence.findUnique({where});
 if(course){
 const key={studentId_date_courseId:{studentId:user.id,date,courseId}};
 const row=await tx.attendance.findUnique({where:key});
 if(row?.status==='present'&&!row.deletedAt)return null;
 const data={status:'present',reason:'',teacherId:userId,source:'QR',deletedAt:null};
 await tx.attendance.upsert({where:key,create:{schoolId,studentId:user.id,date,courseId,...data},update:{...data,version:{increment:1}}});
 }else if(daily?.statut==='PRESENT'&&!daily.deletedAt)return null;
 if(daily?.statut==='PRESENT'&&!daily.deletedAt)return daily;
 const data={statut:'PRESENT',heureArrivee:at,deletedAt:null,validePar:userId};
 return tx.presence.upsert({where,create:{schoolId,userId:user.id,date:dateKey,...data},update:data});
 },{isolationLevel:'Serializable'}).catch(err=>{if(err.code==='P2002')return null; throw err});
 if(!saved)return duplicate();
 await auditFromRequest(request,{schoolId,userId,action:'PRESENCE_QR_SCAN',entity:'Presence',entityId:saved.id,after:{courseId,date,userId:user.id,status:'PRESENT'}});
 return NextResponse.json({success:true,user,presence:saved},{status:201});
 }catch(err){return err instanceof AuthError?error(err.message,err.status):error('Pointage non confirmé. Réessayez.',500)}
}
