import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID, randomBytes} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {signAccessToken} from '../../src/lib/auth/jwt.ts';
import {normalizeSubscription,validSubscription,validPushEndpoint} from '../../src/services/notifications/pushValidation.ts';

const local=process.env.GRADEUP_TEST_BASE_URL;
const db=new PrismaClient();
const roles=['ADMIN','LECTEUR','CAISSIER','TEACHER','STUDENT','PARENT'];
const subPath='/api/notifications/push/subscribe';
function device(){
 return {endpoint:'https://fcm.googleapis.com/fcm/send/gradeup-test-'+randomUUID(),keys:{
   auth:randomBytes(16).toString('base64url'),p256dh:Buffer.concat([Buffer.from([4]),randomBytes(64)]).toString('base64url')
 }};
}
test('Valid push destinations and subscription shape',()=>{
 const sub=device();
 assert.ok(validSubscription(sub));
 const padded=Object.fromEntries(Object.entries(sub.keys).map(([name,v])=>[name,Buffer.from(v,'base64url').toString('base64')]));
 assert.deepEqual(normalizeSubscription({...sub,keys:padded}),sub);
 assert.equal(normalizeSubscription({...sub,keys:{...padded,auth:'invalid'}}),null);
 assert.equal(normalizeSubscription({...sub,endpoint:'https://example.test/private'}),null);
 for(const url of ['http://localhost:9000/','https://example.test/push','https://fcm.googleapis.com.example.test/send','https://fcm.googleapis.com:9999/path'])
   assert.equal(validPushEndpoint(url),false);
 assert.equal(validSubscription({...device(),keys:{}}),false);
});
test('Two isolated schools and six roles', {skip:!local},async t=>{
 assert.equal(new URL(local).hostname,'127.0.0.1');
 assert.equal(new URL(process.env.DATABASE_URL).hostname,'127.0.0.1');
 assert.match(new URL(process.env.DATABASE_URL).pathname,/^\/gradeup_ready_/);
 const schoolIds=[];
 t.after(async()=>{
   await db.school.deleteMany({where:{id:{in:schoolIds}}});
   await db.$disconnect();
 });
 async function fixture(){
   const id=randomUUID();
   const school=await db.school.create({data:{name:'Test push '+id,email:id+'@example.test',password:'disabled',inviteCode:id}});
   schoolIds.push(school.id);
   const people={};
   for(const role of roles) {
     const user=await db.user.create({data:{schoolId:school.id,fullName:'Test '+role,email:randomUUID()+'@example.test',password:'disabled',role,parentCode:randomUUID()}});
     const token=signAccessToken({sub:user.id,schoolId:school.id,role,name:user.fullName,authVersion:0});
     people[role]={...user,cookie:'gradeup_token='+token,subscription:device()};
   }
   return people;
 }
 const first=await fixture(),second=await fixture();
 async function api(user,path,method='GET',body,status=200){
   const response=await fetch(local+path,{method,headers:{cookie:user?.cookie||'','content-type':'application/json'},body:body?JSON.stringify(body):undefined});
   const json=await response.json().catch(()=>({}));
   assert.equal(response.status,status,method+' '+path+' '+user?.role+' '+response.status+' '+(json.error||''));
   const cookie=response.headers.getSetCookie().find(c=>c.startsWith('gradeup_push_device='));
   if(cookie)user.cookie=user.cookie.split(';')[0]+'; '+cookie.split(';')[0];
   return json;
 }
 await api(null,subPath,'GET',undefined,401);
 for(const group of [first,second]){
   for(const user of Object.values(group)){
     const config=await api(user,subPath);
     const payload={publicKey:config.publicKey,userId:user.id,subscription:user.subscription};
     await api(user,subPath,'POST',{...payload,userId:second.ADMIN.id===user.id?first.ADMIN.id:second.ADMIN.id},403);
     await api(user,subPath,'POST',{...payload,subscription:{...user.subscription,keys:{}}},400);
     await api(user,subPath,'POST',payload);
     await api(user,subPath,'POST',payload);
     assert.equal(await db.pushSubscription.count({where:{userId:user.id}}),1);
   }
 }
 const config=await api(first.ADMIN,subPath);
 await api(first.ADMIN,subPath,'POST',{publicKey:config.publicKey,userId:first.ADMIN.id,subscription:second.ADMIN.subscription},409);
 const schoolId=first.ADMIN.schoolId;
 const message='Test '+randomUUID();
 await api(first.ADMIN,'/api/notifications','POST',{schoolId,message,targetRole:'USER',targetUserId:second.PARENT.id},404);
 await api(first.LECTEUR,'/api/notifications','POST',{schoolId,message},403);
 const entries=await db.$transaction(async tx=>{
   const shared=await tx.notification.create({data:{schoolId,message}});
   const personal=await tx.notification.create({data:{schoolId,message,userId:first.PARENT.id}});
   const cashier=await tx.notification.create({data:{schoolId,message,targetRole:'CAISSIER'}});
   const counts=await Promise.all([shared,personal,cashier].map(n=>tx.pushDelivery.count({where:{notificationId:n.id}})));
   assert.deepEqual(counts,[6,1,1]);
   await tx.pushDelivery.updateMany({where:{notificationId:{in:[shared.id,personal.id,cashier.id]}},data:{nextAt:new Date(Date.now()+3600000)}});
   return {shared,personal,cashier};
 });
 for(const role of roles){
   for(const [group,same] of [[first,true],[second,false]]){
     const user=group[role];
     const {notifications}=await api(user,'/api/notifications?inbox=1');
     for(const [name,row] of Object.entries(entries)){
       const allowed=same&&(name==='shared'||(name==='personal'?role==='PARENT':role==='CAISSIER'));
       assert.equal(notifications.some(n=>n.id===row.id),allowed,role+' '+name);
       await api(user,'/api/notifications/'+row.id,'GET',undefined,allowed?200:403);
     }
   }
 }
 await api(first.LECTEUR,'/api/notifications/'+entries.shared.id,'PUT',{read:true},403);
 await api(first.STUDENT,'/api/notifications/'+entries.shared.id,'PUT',{read:true});
 for(const user of [first.STUDENT,first.TEACHER]){
   const {notifications}=await api(user,'/api/notifications');
   assert.equal(notifications.find(n=>n.id===entries.shared.id).read,user.role==='STUDENT');
 }
 await api(first.PARENT,'/api/auth/logout','POST');
 assert.equal(await db.pushSubscription.count({where:{userId:first.PARENT.id}}),0);
 assert.equal(await db.pushDelivery.count({where:{notificationId:entries.personal.id}}),0);
 await api(first.LECTEUR,subPath,'DELETE');
 assert.equal(await db.pushSubscription.count({where:{userId:first.LECTEUR.id}}),0);
 assert.equal(await db.pushSubscription.count({where:{userId:second.LECTEUR.id}}),1);
 await db.user.update({where:{id:first.CAISSIER.id},data:{active:false}});
 await api(first.CAISSIER,subPath,'GET',undefined,403);
});
