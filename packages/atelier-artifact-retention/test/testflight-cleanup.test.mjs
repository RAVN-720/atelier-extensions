import { test } from 'vitest'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupTestflight } from '../testflight-cleanup.mjs'
test('preserves records, latest archives, active/uncertain runs and outside symlink targets', () => {
 const root=mkdtempSync(join(tmpdir(),'release-cleanup-')); const now=Date.now()
 const make=(n,status,days,step='tests')=>{const dir=join(root,`${n}-aaaaaaaaaaaa`);mkdirSync(join(dir,'source/node_modules'),{recursive:true});mkdirSync(join(dir,'App.xcarchive'));writeFileSync(join(dir,'release.json'),JSON.stringify({status,step,startedAt:new Date(now-days*86400000).toISOString()}));return dir}
 try {
  const old=make(1,'uploaded',20); for(let n=2;n<=4;n++)make(n,'uploaded',n)
  const fresh=make(5,'failed',1), failed=make(6,'failed',8), active=make(7,'running',20), uncertain=make(8,'upload-unconfirmed',20,'upload'), busy=make(9,'uploaded',20)
  const outside=join(root,'outside');mkdirSync(outside);const linked=make(10,'uploaded',20);rmSync(join(linked,'source/node_modules'),{recursive:true});symlinkSync(outside,join(linked,'source/node_modules'))
  cleanupTestflight(root,{now,processes:busy})
  assert.ok(existsSync(join(old,'release.json')));assert.ok(!existsSync(join(old,'App.xcarchive')))
  assert.ok(existsSync(join(root,'2-aaaaaaaaaaaa/App.xcarchive')))
  for(const dir of [fresh,active,uncertain,busy]) assert.ok(existsSync(join(dir,'source/node_modules')))
  assert.ok(!existsSync(join(failed,'source/node_modules')));assert.ok(existsSync(outside));assert.ok(existsSync(join(linked,'source/node_modules')))
 } finally {rmSync(root,{recursive:true,force:true})}
})
