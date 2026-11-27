import test from 'node:test'
import assert from 'node:assert/strict'
import {Quaternion, Vector3} from 'three'
import {advanceTwinPose, animateTwinTilt, simulatedTwinAcceleration, trackTwinTilt, twinAngles} from '../src/twinTilt.ts'
import {activeAlert, effectiveStatus} from '../src/station.ts'
import {flockSignal, measureFlock, seedFlock, stepFlock} from '../src/flockModel.ts'
import {readMapLines} from '../src/geojson.ts'

test('backend loss overrides held online state and a fresh snapshot restores it', () => {
  const online = {status:'live'}
  assert.equal(effectiveStatus(online,true,40),'live')
  assert.equal(effectiveStatus(online,false,40),'backend_lost')
  assert.equal(effectiveStatus(online,true,1800),'backend_lost')
  assert.equal(effectiveStatus(online,true,0),'live')
})

test('a turn about the measured Z axis keeps the face aimed in the same direction', () => {
  const reference = new Quaternion().setFromAxisAngle(new Vector3(1,0,0),.25)
  const pose = reference.clone()
  const front = new Vector3(0,0,1)
  const up = new Vector3(0,9.80665,0)
  for(let step=1;step<=6;step++){
    const expected = reference.clone().multiply(new Quaternion().setFromAxisAngle(front,step*Math.PI/36))
    const acceleration=up.clone().applyQuaternion(expected.clone().invert()).toArray()
    advanceTwinPose(pose,[-acceleration[1],acceleration[0],acceleration[2]],[0,0,25],.2)
    assert.ok(pose.angleTo(expected)<1e-6)
    assert.ok(front.clone().applyQuaternion(pose).distanceTo(front.clone().applyQuaternion(reference))<1e-6)
  }
  const angles=twinAngles(reference.clone().invert().multiply(pose))
  assert.ok(Math.abs(angles.x+30)<1e-6)
  assert.ok(Math.abs(angles.y)<1e-6)
})

test('measured collar inputs point the face left, right, up and down on the model', () => {
  const front=new Vector3(0,0,1)
  const up=new Vector3(0,9.80665,0)
  const moves=[
    {gyro:[30,0,0],axis:[0,-1,0],face:[-.5,0]},
    {gyro:[-30,0,0],axis:[0,1,0],face:[.5,0]},
    {gyro:[0,-30,0],axis:[-1,0,0],face:[0,.5]},
    {gyro:[0,30,0],axis:[1,0,0],face:[0,-.5]},
  ]
  for(const {gyro,axis,face} of moves){
    const pose=new Quaternion()
    const rotationAxis=new Vector3(...axis)
    for(let sample=1;sample<=5;sample++){
      const expected=new Quaternion().setFromAxisAngle(rotationAxis,sample*Math.PI/30)
      const gravity=up.clone().applyQuaternion(expected.invert())
      advanceTwinPose(pose,[-gravity.y,gravity.x,gravity.z],gyro,.2)
    }
    const direction=front.clone().applyQuaternion(pose)
    assert.ok(Math.abs(direction.x-face[0])<1e-6)
    assert.ok(Math.abs(direction.y-face[1])<1e-6)
  }
})

test('3D twin passes vertical without flipping from one physical sample to the next', () => {
  const pose = new Quaternion()
  for (let degrees=0; degrees<=200; degrees+=5) {
    const previous = pose.clone()
    const sample = simulatedTwinAcceleration(0, degrees)
    trackTwinTilt(pose, sample)
    assert.ok(previous.angleTo(pose)<.09, `Jump near ${degrees} degrees`)
    const direction = new Vector3(...sample).normalize().applyQuaternion(pose)
    assert.ok(direction.distanceTo(new Vector3(0,1,0))<1e-6)
  }
  const beforeImpact = pose.clone()
  trackTwinTilt(pose, [12,9,7])
  assert.deepEqual(pose.toArray(),beforeImpact.toArray())
})

test('3D twin blends lateral motion at a consistent rate across display frame speeds', () => {
  const destination = new Quaternion()
  trackTwinTilt(destination, simulatedTwinAcceleration(75,0))
  assert.ok(Math.abs(destination.z)>.5)
  const at30 = new Quaternion(), at60 = new Quaternion()
  for(let i=0;i<6;i++) animateTwinTilt(at30,destination,1/30)
  for(let i=0;i<12;i++) animateTwinTilt(at60,destination,1/60)
  assert.ok(at30.angleTo(at60)<.06)
  assert.ok(at60.angleTo(destination)<.5)
  assert.ok(at60.angleTo(destination)>.05)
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
