import {db} from '@/lib/db';
import {authenticateRequestActive,AuthError} from '@/lib/auth/authenticate';
import {NextRequest} from 'next/server';
import {notifyUser} from '@/services/notifications/notificationEngine';
import {studentName} from '@/lib/card-validity';
import {createHash} from 'crypto';
function problem(error:string,status:number){return Response.json({error},{status})}
function failure(e:unknown){return e instanceof AuthError?problem(e.message,e.status):problem('Rapport indisponible.',500)}
export async function GET(req:NextRequest){
 try{
 const {schoolId,role}=await authenticateRequestActive(req);
 if(role!=='ADMIN'&&role!=='LECTEUR')return problem('Accès refusé.',403);
 const id=req.nextUrl.searchParams.get('id');
 if(id){const r=await db.attendanceReport.findFirst({where:{id,schoolId}});return r?Response.json(r.snapshot):problem('Liste inconnue.',404)}
 const cursor=req.nextUrl.searchParams.get('cursor');
 const data=await db.attendanceReport.findMany({where:{schoolId},orderBy:[{createdAt:'desc'},{id:'desc'}],take:21,...(cursor?{cursor:{id:cursor},skip:1}:{})});
 return Response.json({reports:data.slice(0,20).map(r=>{const {school,teacher,subject,group}=r.snapshot as Record<string,string>;return {id:r.id,date:r.date,teacher,group,subject,school}}),more:data.length>20})
 }catch(e){return failure(e)}
}
export async function POST(req:NextRequest){
 try{
 const {schoolId,role,userId}=await authenticateRequestActive(req);
 if(role!=='TEACHER')return problem('Envoi réservé aux enseignants.',403);
 const {courseId,date}=await req.json();
 if(typeof courseId!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return problem('Cours ou date incorrecte.',400)
 const course=await db.course.findFirst({where:{schoolId,id:courseId,teacherId:userId,deletedAt:null},include:{school:{select:{name:true,academicYear:true}},teacher:{select:{fullName:true,postName:true}},class:true}});
 if(!course)return problem('Cours non attribué.',403);
 const students=await db.user.findMany({where:{schoolId,role:'STUDENT',active:true,deletedAt:null,classEnrollments:{some:{classId:course.classId}}},select:{id:true,fullName:true,postName:true,gender:true,matricule:true},orderBy:[{fullName:'asc'},{id:'asc'}]});
 const marks=await db.attendance.findMany({where:{schoolId,courseId,date,deletedAt:null}});
 const byId=new Map(marks.map(x=>[x.studentId,x]));
 if(!students.length||students.some(s=>!byId.has(s.id)))return problem('Terminez et enregistrez l’appel avant l’envoi.',422);
 const cls=course.class;
 const snapshot={school:course.school.name,year:course.school.academicYear,teacher:studentName(course.teacher),subject:course.name,date,group:[cls.name,cls.level,cls.cycle,cls.section,cls.option].filter(Boolean).join(' / '),rows:students.map(s=>({name:studentName(s),gender:s.gender,number:s.matricule||'',status:byId.get(s.id)!.status}))};
 const id=createHash('sha256').update(JSON.stringify([schoolId,userId,courseId,snapshot])).digest('hex');
 const result=await db.attendanceReport.createMany({data:[{id,schoolId,teacherId:userId,courseId,date,snapshot}],skipDuplicates:true});
 if(result.count)await notifyUser({schoolId,senderId:userId,targetRole:'ADMIN',type:'ATTENDANCE',title:'Feuille de présence reçue',message:cls.name+' · '+course.name+' · '+date,metadata:{reportId:id,logo:'/logo-gradeup.png'}});
 return Response.json({id,snapshot},{status:result.count?201:200})
 }catch(e){return failure(e)}
}
