import {useEffect, useState} from 'react'
import {flockSignal, measureFlock, seedFlock, stepFlock, type Scenario} from './flockModel'
import {number} from './station'

const baseline=measureFlock(seedFlock()).rms
const scenarios: Record<Scenario,string>={graze:'Обычный выпас',separate:'Отделение животного',disturbance:'Резкое беспокойство',scatter:'Рассеивание'}
const signals={scatter:'Рост разброса при синхронном движении',synchronized:'Синхронное ускорение группы',separation:'Животное удалилось от группы'}

export function Flock() {
  const [scenario,setScenario]=useState<Scenario>('graze')
  const [selected,setSelected]=useState(0)
  const [run,setRun]=useState({agents:seedFlock(),time:0,events:[] as {kind:keyof typeof signals;time:number}[]})
  useEffect(()=>{
    const timer=window.setInterval(()=>setRun(previous=>{
      const time=previous.time+.1
      const agents=stepFlock(previous.agents,scenario,time,.1)
      const signal=flockSignal(agents,baseline)
      const events=signal&&!previous.events.some(event=>event.kind===signal)
        ? [...previous.events,{kind:signal,time}] : previous.events
      return {agents,time,events}
    }),100)
    return ()=>clearInterval(timer)
  },[scenario])
  const m=measureFlock(run.agents)
  const extent=Math.max(70,...run.agents.map(a=>Math.max(Math.abs(a.x)*1.2,Math.abs(a.y)*1.85)))
  const animal=m.rows[selected]
  return <section className="flock-layout">
    <div className="panel flock-map">
      <div className="panel-head"><div><h2>Поведение стада</h2><p>Координаты, скорости и разброс агентов</p></div><span className="chip amber">SIMULATED · {run.agents.length}</span></div>
      <svg viewBox={`${-extent} ${-extent*.65} ${extent*2} ${extent*1.3}`} role="img" aria-label="Позиции моделируемого стада">
        <defs><pattern id="flock-grid" width="10" height="10" patternUnits="userSpaceOnUse"><path d="M10 0H0V10" stroke="#65839a" strokeOpacity=".23" strokeWidth=".35" fill="none"/></pattern></defs>
        <rect x={-extent} y={-extent*.65} width={2*extent} height={extent*1.3} fill="url(#flock-grid)"/>
        <circle cx={m.x} cy={-m.y} r={m.rms} fill="#75cbb1" fillOpacity=".05" stroke="#75cbb1" strokeWidth=".4" strokeDasharray="2 1.2" />
        <path d={`M${m.x-2} ${-m.y}h4 M${m.x} ${-m.y-2}v4`} stroke="#dbf6ee" strokeWidth=".5" />
        {run.agents.map(a=><g key={a.id}>
          <line x1={a.x} y1={-a.y} x2={a.x+a.vx*1.6} y2={-a.y-a.vy*1.6} stroke="#e6c280" strokeWidth=".5"/>
          <circle cx={a.x} cy={-a.y} r={a.id===selected?2.3:1.3}
            stroke={a.id===selected?'#e9faf2':'none'} strokeWidth=".45"
            fill={m.separated.some(p=>p.id===a.id)?'#f0b76f':'#77e5b7'}/>
          <text x={a.x+1.8} y={-a.y+.9} fill="#abcbc6" fontSize="1.9">{a.id+1}</text>
        </g>)}
      </svg>
    </div>
    <aside className="panel flock-panel">
      <div className="panel-head"><h2>Flock Lab</h2><span className="chip amber">СИМУЛЯЦИЯ</span></div>
      <div className="flock-controls">{Object.entries(scenarios).map(([id,label])=><button key={id} aria-pressed={id===scenario} onClick={()=>{
        setScenario(id as Scenario)
        setRun({agents:seedFlock(),time:0,events:[]})
      }}>{label}</button>)}</div>
      <dl className="flock-metrics">
        <dt>Центроид X / Y</dt><dd>{number(m.x)} / {number(m.y)} м</dd>
        <dt>Среднее расстояние</dt><dd>{number(m.mean)} м</dd>
        <dt>Разброс RMS</dt><dd>{number(m.rms)} м</dd>
        <dt>Средняя скорость</dt><dd>{number(m.speed)} м/с</dd>
        <dt>Скорость выше 2,4 м/с</dt><dd>{number(m.fast*100,0)}%</dd>
        <dt>Удалённые агенты</dt><dd>{m.separated.map(a=>`${a.id+1} · ${number(a.distance,0)} м`).join(', ')||'—'}</dd>
      </dl>
      <div className="animal-inspector">
        <label>Агент<select value={selected} onChange={e=>setSelected(Number(e.target.value))}>
          {run.agents.map(agent=><option key={agent.id} value={agent.id}>Тег {agent.id+1}</option>)}
        </select></label>
        <span>{number(animal.distance)} м от центра<br/>{number(animal.speed)} м/с</span>
      </div>
      <div className="flock-events"><h3>События по расчёту</h3>
        {run.events.length===0&&<p className="muted">Пороги не пересечены.</p>}
        {run.events.map(event=><div className="flock-event" key={event.kind}><b>{signals[event.kind]}</b><span>{number(event.time)} с</span></div>)}
      </div>
      <p className="muted">Синхронный сигнал возникает, когда половина агентов движется быстрее 2,4 м/с. Для рассеивания разброс должен дополнительно вырасти в 1,4 раза.</p>
    </aside>
  </section>
}
