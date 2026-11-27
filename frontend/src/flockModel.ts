export type Scenario = 'graze' | 'separate' | 'disturbance' | 'scatter'
export type Agent = {id: number; x: number; y: number; vx: number; vy: number}
export const agentCount = 18

export function seedFlock(): Agent[] {
  return Array.from({length:agentCount},(_,id)=>{
    const angle=id*2.39996
    const radius=Math.sqrt(id+1)*6
    return {id,x:Math.cos(angle)*radius,y:Math.sin(angle)*radius,vx:0,vy:0}
  })
}

export function measureFlock(agents: Agent[]) {
  const n=agents.length
  const x=agents.reduce((sum,a)=>sum+a.x,0)/n
  const y=agents.reduce((sum,a)=>sum+a.y,0)/n
  const rows=agents.map(a=>({id:a.id,distance:Math.hypot(a.x-x,a.y-y),speed:Math.hypot(a.vx,a.vy)}))
  const mean=rows.reduce((sum,a)=>sum+a.distance,0)/n
  const rms=Math.sqrt(rows.reduce((sum,a)=>sum+a.distance*a.distance,0)/n)
  const speed=rows.reduce((sum,a)=>sum+a.speed,0)/n
  const fast=rows.filter(a=>a.speed>2.4).length/n
  return {x,y,mean,rms,speed,fast,rows,separated:rows.filter(a=>a.distance>Math.max(38,mean*2.15))}
}

export function stepFlock(agents: Agent[], scenario: Scenario, time: number, dt: number): Agent[] {
  const center=measureFlock(agents)
  return agents.map(agent=>{
    const {id,x,y,vx,vy}=agent
    let ax=(center.x-x)*.012 + Math.sin(id*19+time*.39)*.45 - x*.002
    let ay=(center.y-y)*.012 + Math.cos(id*13+time*.34)*.45 - y*.002
    for (const other of agents) {
      const dx=x-other.x,dy=y-other.y
      const distance=Math.hypot(dx,dy)
      if (distance>0 && distance<7) {ax+=dx*(7-distance)*.07/distance;ay+=dy*(7-distance)*.07/distance}
    }
    if (scenario==='separate' && id===0) {ax+=3.3;ay+=1.9}
    if (scenario==='disturbance' && time<4) {ax+=3.4;ay+=1.7}
    if (scenario==='scatter' && time<12) {
      const radial=Math.atan2(y-center.y,x-center.x)
      ax+=Math.cos(radial)*3.2
      ay+=Math.sin(radial)*3.2
    }
    const drag=Math.exp(-dt*.73)
    const nx=(vx+ax*dt)*drag,ny=(vy+ay*dt)*drag
    return {...agent,x:x+nx*dt,y:y+ny*dt,vx:nx,vy:ny}
  })
}

export function flockSignal(agents: Agent[], baseline: number): 'scatter' | 'synchronized' | 'separation' | null {
  const sample=measureFlock(agents)
  if (sample.fast>=.5 && sample.rms>=baseline*1.4) return 'scatter'
  if (sample.fast>=.5) return 'synchronized'
  return sample.separated.length ? 'separation' : null
}
