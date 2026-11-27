import test from 'node:test'
import assert from 'node:assert/strict'
import {activeAlert, effectiveStatus, orientationTarget} from '../src/station.ts'
import {flockSignal, measureFlock, seedFlock, stepFlock} from '../src/flockModel.ts'
import {readMapLines} from '../src/geojson.ts'

test('backend loss overrides held online state and a fresh snapshot restores it', () => {
  const online = {status:'live'}
  assert.equal(effectiveStatus(online,true,40),'live')
  assert.equal(effectiveStatus(online,false,40),'backend_lost')
  assert.equal(effectiveStatus(online,true,1800),'backend_lost')
  assert.equal(effectiveStatus(online,true,0),'live')
})

test('twin accepts orientation after connecting and invalidates it on loss', () => {
  const offset = {x:32,y:-14}
  assert.equal(orientationTarget(55,10,false,offset),null)
  assert.deepEqual(orientationTarget(55,10,true,offset),{x:23,y:24})
  assert.deepEqual(orientationTarget(32,-14,true,offset),{x:0,y:0})
})

test('presentation alarm follows current evidence and preserves the physical or simulated source', () => {
  const state={status:'live',mode:'simulation',gps_status:'fix',outside:true,
    vision:{status:'lost',outside:true},high_activity:false,inactivity:{active:false}}
  assert.deepEqual(activeAlert(state,true,false),{type:'boundary',source:'simulation'})
  assert.equal(activeAlert(state,false,false),null)
  assert.equal(activeAlert(state,true,true),null)
  state.gps_status='stale'
  assert.equal(activeAlert(state,true,false),null)
  state.vision.status='tracked'
  assert.deepEqual(activeAlert(state,true,true),{type:'boundary',source:'camera'})
  state.status='offline'
  assert.deepEqual(activeAlert(state,true,false),{type:'offline',source:'simulation'})
})

test('the agent model raises signals from calculated movement, not scenario selection', () => {
  const baseline=measureFlock(seedFlock()).rms
  const expected={graze:null,separate:'separation',disturbance:'synchronized',scatter:'scatter'}
  for (const [scenario,kind] of Object.entries(expected)) {
    let agents=seedFlock()
    assert.equal(flockSignal(agents,baseline),null)
    const events=new Set()
    for (let step=1;step<=180;step++) {
      agents=stepFlock(agents,scenario,step*.1,.1)
      const signal=flockSignal(agents,baseline)
      if (signal) events.add(signal)
    }
    if (kind) assert.ok(events.has(kind),scenario)
    else assert.equal(events.size,0)
  }
})

test('local map import uses WGS84 longitude/latitude order and rejects invalid coordinates', () => {
  const map = {type:'FeatureCollection',features:[{geometry:{type:'LineString',coordinates:[[74.5,42.2],[74.6,42.3]]}}]}
  assert.deepEqual(readMapLines(JSON.stringify(map)),[[{lat:42.2,lon:74.5},{lat:42.3,lon:74.6}]])
  map.features[0].geometry.coordinates[0]=[74.5,120]
  assert.throws(()=>readMapLines(JSON.stringify(map)),/WGS84/)
})
