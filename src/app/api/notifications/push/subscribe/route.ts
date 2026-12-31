import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { authenticateRequestActive, AuthError } from '@/lib/auth/authenticate';
import { normalizeSubscription, validPushEndpoint } from '@/services/notifications/pushValidation';
import { pushConfig, sendDevice } from '@/services/notifications/pushSender';
import { persistentRateLimit } from '@/lib/api/persistent-rate-limit';
import { resumePush } from '@/services/notifications/schedule';

const cookie='gradeup_push_device';
function failure(error:unknown) {
  return error instanceof AuthError ? NextResponse.json({error:error.message},{status:error.status})
    : NextResponse.json({error:'Impossible de confirmer cet appareil. Réessayez.'},{status:503});
}
export async function GET(req: NextRequest) {
  try {
    const auth=await authenticateRequestActive(req);
    const config=pushConfig();
    if(!config) return NextResponse.json({error:'Notifications indisponibles. Configuration serveur à vérifier.'},{status:503});
    const pref=await db.notificationPreference.findUnique({where:{userId:auth.userId},select:{push:true}});
    resumePush();
    return NextResponse.json({...config,enabled:pref?.push!==false},{headers:{'Cache-Control':'private, no-store'}});
  } catch(e) {return failure(e);}
}
export async function POST(req: NextRequest) {
  try {
    const auth=await authenticateRequestActive(req);
    const body=await req.json().catch(()=>null);
    if (body?.userId!==auth.userId || (body.schoolId && body.schoolId!==auth.schoolId))
      return NextResponse.json({error:'Cet appareil doit être associé à votre propre compte.'},{status:403});
    const config=pushConfig();
    if (!config) return NextResponse.json({error:'Notifications temporairement indisponibles.'},{status:503});
    if (body.publicKey!==config.publicKey) return NextResponse.json({error:'Rechargez GradeUp pour actualiser votre abonnement.'},{status:409});
    if(!validPushEndpoint(body.subscription?.endpoint)){
      return NextResponse.json({error:'Ce navigateur utilise un service de notifications non compatible. Essayez Chrome, Edge ou Firefox.',foreground:true},{status:400});
    }
    const sub=normalizeSubscription(body.subscription);
    if(!sub) return NextResponse.json({error:'Clés d’abonnement invalides. Renouvelez les notifications.',renew:true},{status:400});
    const {endpoint,keys:{auth:key,p256dh}}=sub;
    const old=req.cookies.get(cookie)?.value;
    const userId=auth.userId;
    const device=await db.$transaction(async tx=>{
      const existing=await tx.pushSubscription.findUnique({where:{endpoint}});
      if(existing && (existing.userId!==userId || existing.p256dh!==p256dh || existing.auth!==key)) return null;
      if(old && old!==existing?.id) await tx.pushSubscription.deleteMany({where:{id:old,userId}});
      if(existing && existing.authVersion!==auth.authVersion)
        await tx.pushDelivery.deleteMany({where:{subscriptionId:existing.id}});
      const data={authVersion:auth.authVersion??0,deletedAt:null};
      if(!existing && await tx.pushSubscription.count({where:{userId}})>=20)
        throw new AuthError('Limite d’appareils atteinte. Retirez un ancien appareil.',429);
      return existing ? tx.pushSubscription.update({where:{id:existing.id},data})
        : tx.pushSubscription.create({data:{userId,endpoint,p256dh,auth:key,...data}});
    });
    if(!device) return NextResponse.json({error:'Renouvelez cet abonnement sur cet appareil.',renew:true},{status:409});
    const response=NextResponse.json({success:true});
    response.cookies.set(cookie,device.id,{httpOnly:true,sameSite:'lax',secure:req.nextUrl.protocol==='https:',path:'/',maxAge:31536000});
    resumePush();
    return response;
  } catch(e) {return failure(e);}
}
export async function DELETE(req: NextRequest) {
  try {
    const auth=await authenticateRequestActive(req);
    const id=req.cookies.get(cookie)?.value;
    if(id) await db.pushSubscription.deleteMany({where:{id,userId:auth.userId}});
    const response=NextResponse.json({success:true});
    response.cookies.delete(cookie);
    return response;
  } catch(e) {return failure(e);}
}
export async function PUT(req: NextRequest) {
  try {
    const auth=await authenticateRequestActive(req);
    const id=req.cookies.get(cookie)?.value;
    const device=id && await db.pushSubscription.findFirst({where:{id,userId:auth.userId,authVersion:auth.authVersion??0,deletedAt:null}});
    if(!device) return NextResponse.json({error:'Activez les notifications sur cet appareil.',renew:true},{status:409});
    const limit=await persistentRateLimit('push-test:'+auth.userId, 4, 60000);
    if(!limit.ok) return NextResponse.json({error:'Patientez une minute avant de refaire un test.'},{status:429});
    const body=await req.json().catch(()=>null);
    const tag=typeof body?.tag==='string' && /^gradeup-test-[0-9a-f-]{36}$/.test(body.tag)?body.tag:'gradeup-test';
    const result=await sendDevice(device,tag,true);
    if(result==='expired') await db.pushSubscription.deleteMany({where:{id:device.id,userId:auth.userId}});
    if(result==='expired')return NextResponse.json({error:'Abonnement expiré. Réactivez les notifications.',renew:true,expired:true},{status:409});
    return result==='sent' ? NextResponse.json({success:true}) : NextResponse.json({error:'Envoi du test non confirmé. Vérifiez la réception avant de réessayer.'},{status:503});
  } catch(e) {return failure(e);}
}
