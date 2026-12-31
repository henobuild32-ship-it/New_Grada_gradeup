import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {preparePush,registerPushNotifications,pushStarting,showOpenAlert,detachDevice,testPush} from '../../src/services/notifications/pushRegistration.ts';

test('Les alertes locales restent disponibles pendant une inscription lente et une annulation empêche la sauvegarde tardive',async t=>{
  const original=new Map();
  function mock(key,value){
    original.set(key,Object.getOwnPropertyDescriptor(globalThis,key));
    Object.defineProperty(globalThis,key,{value,configurable:true});
  }
  t.after(()=>{
    for(const [key,prop] of original) {
      if(prop)Object.defineProperty(globalThis,key,prop);
      else delete globalThis[key];
    }
  });
  let finish,requests=0,saved=0,received=0,enrolled=0;
  const publicKey=randomBytes(65).toString('base64url');
  const sub={
    endpoint:'https://fcm.googleapis.com/fcm/send/unit-only',
    getKey:name=>Uint8Array.from(randomBytes(name==='auth'?16:65)).buffer,
    toJSON:()=>({})
  };
  const manager={
    getSubscription:async()=>null,
    subscribe:()=>new Promise(resolve=>{enrolled++;finish=()=>resolve(sub);})
  };
  const registration={
    active:{scriptURL:'https://example.test/'+(process.env.NODE_ENV==='production'?'sw.js':'dev-sw.js')},
    pushManager:manager,showNotification:async()=>{received++;},
  };
  const worker=Object.assign(new EventTarget(),{getRegistration:async()=>registration,ready:Promise.resolve(registration)});
  mock('navigator',{onLine:true,serviceWorker:worker});
  mock('Notification',{permission:'granted'});
  mock('window',{isSecureContext:true,Notification,PushManager:class{},setTimeout,clearTimeout});
  mock('fetch',async (_path,{method})=>{
    if(method==='GET')requests++;
    if(method==='POST')saved++;
    return Response.json(method==='GET'?{publicKey,enabled:true}:{success:true});
  });
  preparePush('one');
  const first=registerPushNotifications('one');
  assert.equal(pushStarting('one'),true);
  assert.equal(first,registerPushNotifications('one'));
  assert.equal(await showOpenAlert('one','demo',true),true);
  assert.equal(await showOpenAlert('other','demo',true),false);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual([received,requests,saved,enrolled],[1,1,0,1]);
  finish();
  assert.equal((await first).ok,true);
  assert.equal(pushStarting('one'),false);
  assert.equal((await registerPushNotifications('one')).ok,true);
  assert.equal(saved,1);
  const second=registerPushNotifications('two');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(pushStarting('two'),true);
  await detachDevice();
  finish();
  assert.equal((await second).ok,false);
  assert.equal(pushStarting('two'),false);
  assert.equal(saved,1);

  let ack=true;
  globalThis.fetch=async (_path,{body})=>{
    const {tag}=JSON.parse(body);
    assert.match(tag,/^gradeup-test-/);
    worker.dispatchEvent(new MessageEvent('message',{data:{type:'PUSH_NOTIFICATION_RECEIVED',data:{tag:ack?tag:'gradeup-test-old'}}}));
    return Response.json({error:'Envoi non confirmé'},{status:503});
  };
  registration.getNotifications=async()=>[];
  assert.equal(await testPush(),'received');
  ack=false;
  await assert.rejects(testPush(),/Envoi non confirmé/);
  globalThis.fetch=async()=>Response.json({success:true});
  assert.equal(await testPush(),'sent');

  let tries=0,renewed=0;
  manager.getSubscription=async()=>sub;
  globalThis.fetch=async(_path,{method})=>{
    if(method==='GET')return Response.json({enabled:true,publicKey});
    if(method==='POST'){renewed++;return Response.json({success:true});}
    if(++tries===1)return Response.json({renew:true,error:'Appareil à réassocier'},{status:409});
    return Response.json({success:true});
  };
  assert.equal(await testPush('one'),'sent');
  assert.deepEqual([tries,renewed],[2,1]);
  // A repeated refusal must not cause unbounded automatic subscriptions.
  let detached=0;
  sub.unsubscribe=async()=>{detached++;return true;};
  globalThis.fetch=async(_path,{method})=>method==='PUT'?
    Response.json({renew:true,expired:true,error:'Abonnement expiré'},{status:409}):Response.json({success:true});
  await assert.rejects(testPush('one'),/expiré/);
  assert.equal(detached,1);
});
