import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installAuthenticatedFetchRecovery } from '../../src/lib/auth/authenticated-fetch.ts'
import { useAppStore } from '../../src/lib/store.ts'

test('Une réponse de session antérieure à la connexion ne déconnecte pas le professeur',async t=>{
  const original = globalThis.fetch
  const initial = useAppStore.getState()
  t.after(()=>{ globalThis.fetch=original; useAppStore.setState(initial) })
  let finish
  const pending = new Promise(resolve=>{finish=resolve})
  const started = Promise.withResolvers()
  globalThis.fetch = async path => {
    if(path==='/api/auth/me') return Response.json({user:null})
    assert.equal(path,'/api/auth/refresh')
    started.resolve()
    return pending
  }
  const loading=initial.hydrateSession()
  await started.promise
  initial.setUser({id:'fresh',role:'TEACHER'})
  initial.setCurrentPage('teacher-dashboard')
  finish(new Response(null,{status:401}))
  await loading
  assert.equal(useAppStore.getState().user?.id,'fresh')
  assert.equal(useAppStore.getState().currentPage,'teacher-dashboard')
})
test('Une ancienne réponse de profil ne remplace pas un autre compte',async t=>{
  const original = globalThis.fetch
  const initial = useAppStore.getState()
  t.after(()=>{ globalThis.fetch=original; useAppStore.setState(initial) })
  const pending = Promise.withResolvers()
  globalThis.fetch = async () => pending.promise
  const loading=initial.hydrateSession()
  initial.setUser({id:'new',role:'PARENT'})
  pending.resolve(Response.json({user:{id:'old',role:'ADMIN'}}))
  await loading
  assert.equal(useAppStore.getState().user?.id,'new')
})

test('Un changement de session empêche le rejeu d’une requête précédente',async t=>{
  const original = globalThis.window
  const origin = 'https://gradeup.example.test'
  const pending = Promise.withResolvers()
  const started = Promise.withResolvers()
  let mutations=0, expired=0
  globalThis.window = {
    location:{origin},
    dispatchEvent(){expired++},
    fetch:async req=>{
      if (req==='/api/auth/refresh') {started.resolve();return pending.promise}
      if (req.url.endsWith('/api/auth/login'))return Response.json({ok:true})
      mutations++
      return new Response(null,{status:401})
    },
  }
  const uninstall=installAuthenticatedFetchRecovery()
  t.after(()=>{uninstall(); if(original)globalThis.window=original;else delete globalThis.window})
  const saving=window.fetch(origin+'/api/cahier/evaluations',{method:'POST'})
  await started.promise
  await window.fetch(origin+'/api/auth/login',{method:'POST'})
  pending.resolve(Response.json({ok:true}))
  assert.equal((await saving).status,401)
  assert.equal(mutations,1)
  assert.equal(expired,0)
})
