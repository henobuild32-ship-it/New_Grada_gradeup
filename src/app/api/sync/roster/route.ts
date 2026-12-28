import type {Prisma} from '@prisma/client';
import {NextRequest} from 'next/server';
import {authenticateRequestActive,AuthError} from '@/lib/auth/authenticate';
import {db} from '@/lib/db';
import {generateReadableCode} from '@/lib/code-generation';
import {hashPassword} from '@/lib/password';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {assertYearOpen} from '@/lib/year-status';
const input=z.object({apply:z.boolean(),rows:z.array(z.object({
 name:z.string().trim().min(2).max(160),post:z.string().trim().max(80),
 gender:z.enum(['M','F']),group:z.string().trim().min(1).max(150),number:z.string().trim().min(1).max(60),
 email:z.union([z.string().email(),z.literal('')]),birth:z.union([z.literal(''),z.string().date()])
})).min(1).max(100)});
const bad=(error:string,status=422)=>Response.json({error},{status});
const key=(s:string)=>s.trim().toLowerCase();
export async function POST(req:NextRequest){
 try{
 const auth=await authenticateRequestActive(req);
 const {schoolId}=auth;
 if(auth.role!=='ADMIN')return bad('Administration uniquement.',403);
 const parsed=input.safeParse(await req.json());
 if(!parsed.success){const issue=parsed.error.issues[0];return bad('Ligne '+(Number(issue.path[1]??0)+1)+' · champ '+String(issue.path[2]??'liste')+' invalide.')}
 const {apply,rows}=parsed.data;
 try{await assertYearOpen(schoolId)}catch{return bad('Année verrouillée.',403)}
 const school=await db.school.findUniqueOrThrow({where:{id:schoolId},select:{academicYear:true}});
 const classes=await db.schoolClass.findMany({where:{schoolId,deletedAt:null},select:{id:true,name:true}});
 const numbers=rows.map(r=>key(r.number)),emails=rows.map(r=>key(r.email)).filter(Boolean);
 if(new Set(numbers).size!==numbers.length||new Set(emails).size!==emails.length)return bad('Doublon dans le fichier.');
 const existing=await db.user.findMany({where:{schoolId,OR:[{matricule:{in:numbers,mode:'insensitive'}},{email:{in:emails,mode:'insensitive'}}]},select:{matricule:true,email:true,fullName:true,postName:true,role:true,gender:true,active:true,deletedAt:true,classEnrollments:{select:{classId:true}}}});
 const create:Array<(typeof rows)[number]&{classId:string;id:string}>=[],errors:string[]=[];
 for(const [i,r] of rows.entries()){
  const groups=classes.filter(c=>key(c.name)===key(r.group));
  const found=existing.filter(e=>key(e.matricule)===key(r.number)||r.email&&key(e.email)===key(r.email));
  if(groups.length!==1){errors.push('Ligne '+(i+1)+' · classe inconnue ou ambiguë ('+r.group+')');continue}
  if(found.length){
   const e=found[0];
   if(found.length!==1||e.role!=='STUDENT'||!e.active||e.deletedAt||key(e.matricule)!==key(r.number)||key(e.fullName)!==key(r.name)||e.gender!==r.gender||key(e.postName)!==key(r.post)||r.email&&key(e.email)!==key(r.email)||!e.classEnrollments.some(x=>x.classId===groups[0].id))errors.push('Ligne '+(i+1)+' · identité ou classe en conflit');
   continue;
  }
  create.push({...r,classId:groups[0].id,id:randomUUID()})
 }
 if(errors.length)return bad(errors.slice(0,5).join(' · '));
 if(apply&&create.length){
  const records:Prisma.UserCreateManyInput[]=[];
  for(const r of create)records.push({id:r.id,schoolId,role:'STUDENT',parentCode:generateReadableCode('P',10),password:await hashPassword(randomUUID()),fullName:r.name,postName:r.post,gender:r.gender,matricule:r.number,academicYear:school.academicYear,email:key(r.email),birthDate:r.birth});
  await db.$transaction(async tx=>{
    const changed=await tx.user.count({where:{schoolId,OR:[{matricule:{in:create.map(r=>r.number),mode:'insensitive'}},{email:{in:create.map(r=>r.email).filter(Boolean),mode:'insensitive'}}]}});
    if(changed)throw Error('conflict');
    await tx.user.createMany({data:records});
    await tx.enrolledClass.createMany({data:create.map(r=>({classId:r.classId,userId:r.id}))});
  },{isolationLevel:'Serializable',timeout:20000});
 }
 return Response.json({created:create.length,unchanged:rows.length-create.length})
 }catch(e){return e instanceof AuthError?bad(e.message,e.status):bad('Import interrompu. Vérifiez les doublons puis relancez le contrôle.',409)}
}
