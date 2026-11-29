import {useEffect, useRef, useState, type ReactNode} from 'react'
import {createRoot} from 'react-dom/client'
import '@fontsource/manrope/cyrillic-400.css'
import '@fontsource/manrope/cyrillic-500.css'
import '@fontsource/manrope/cyrillic-700.css'
import '@fontsource/manrope/latin-400.css'
import '@fontsource/manrope/latin-500.css'
import '@fontsource/manrope/latin-700.css'
import '@fontsource/ibm-plex-mono/cyrillic-400.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import {Camera} from './Camera'
import {Diagnostics} from './Diagnostics'
import {Flock} from './Flock'
import {FieldSummary} from './FieldSummary'
import {readMapLines} from './geojson'
import {Map, type Zone} from './Map'
import {Twin} from './Twin'
import {simulatedTwinAcceleration} from './twinTilt'
import {activeAlert, age, clock, eventNames, number, request, sources, type GpsPoint, type Incident, type Point, type Sample, type Station} from './station'
import {useStation} from './useStation'
import './style.css'
import './display.css'

const statuses = {
  live:'Связь с тегом', disconnected:'Ожидание тега', stale:'Пакеты устарели',
  offline:'Тег отключён', backend_lost:'Сервер недоступен',
}
const gpsLabels = {fix:'GPS подтверждён', no_fix:'Нет GPS фикса', stale:'GPS устарел', poor:'Плохой HDOP', no_quality:'HDOP отсутствует'}
const cameraLabels = {uncalibrated:'Нужна калибровка', lost:'Маркер потерян', outside_plane:'Вне плоскости', tracked:'Маркер распознан'}
const scenarios = {roam:'В зоне', breach:'Выход', return:'Возврат', activity:'Резкое движение', still:'Покой'}

function Mountain() {
  return <svg width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden="true">
    <path d="M3 21 11 8l4 6 3-5 7 12H3Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/>
    <path d="m8.7 12 2.3 2 2-2M15.7 13l2.3 2 2-2" stroke="currentColor" strokeWidth="1.4"/>
  </svg>
}

function Dialog({title, onClose, children, wide=false, hidden=false}: {
  title: string; onClose: ()=>void; children: ReactNode; wide?: boolean; hidden?:boolean
}) {
  useEffect(()=>{
    if (hidden) return
    const listener=(event:KeyboardEvent)=>{if (event.key==='Escape')onClose()}
    window.addEventListener('keydown',listener)
    return ()=>window.removeEventListener('keydown',listener)
  },[hidden,onClose])
  return <div hidden={hidden} className="dialog-backdrop" onClick={event=>{if(event.target===event.currentTarget)onClose()}}>
    <section className={`dialog ${wide?'wide':''}`} role="dialog" aria-modal="true" aria-label={title}>
      <div className="panel-head"><h2>{title}</h2><button aria-label="Закрыть" onClick={onClose}>×</button></div>
      {children}
    </section>
  </div>
}

function Chart({samples, highlight}: {samples: Sample[]; highlight?: number}) {
  const max=Math.max(3, ...samples.map(s=>s.motion))
  const end=samples.length ? Date.parse(samples.at(-1)!.time) : 0
  const start=samples.length ? Date.parse(samples[0].time) : 0
  const points=samples.map(s=>({x:((Date.parse(s.time)-start)/Math.max(1,end-start))*1000,y:85-(s.motion/max)*77}))
  const line=points.map(p=>`${p.x},${p.y}`).join(' ')
  return <svg className="activity-chart" viewBox="0 0 1000 90" preserveAspectRatio="none" role="img" aria-label="История индекса движения">
    <defs><linearGradient id={highlight===undefined?'activity-fill':'replay-fill'} x2="0" y2="1">
      <stop stopColor="#57dca9" stopOpacity=".27"/><stop offset="100%" stopColor="#57dca9" stopOpacity="0"/>
    </linearGradient></defs>
    {[24,45,65,85].map(y=><path key={y} d={`M0 ${y}H1000`} stroke="#27333e" vectorEffect="non-scaling-stroke"/>)}
    {points.length>1&&<>
      <polygon points={`0,85 ${line} 1000,85`} fill={`url(#${highlight===undefined?'activity-fill':'replay-fill'})`}/>
      <polyline points={line} fill="none" stroke="#68e0af" strokeWidth="1.7" vectorEffect="non-scaling-stroke"/>
    </>}
    {highlight!==undefined&&points[highlight]&&<path d={`M ${points[highlight].x} 2 V85`} stroke="#ffc47d" strokeWidth="2" vectorEffect="non-scaling-stroke"/>}
  </svg>
}

function Motion({state,live}:{state:Station|null;live:boolean}) {
  const imu=live&&state?.packet?.imu.valid?state.packet.imu:null
  const trace=state?.trace??[]
  return <section className="panel motion-panel">
    <div className="panel-head"><div><h2>Движение</h2><p>{imu ? 'MPU6050 · история по времени' : 'Ожидание свежих данных IMU'}</p></div>
      <span className="chip">{imu ? `ИНДЕКС ${number(trace.at(-1)?.motion)}` : 'ИСТОРИЯ'}</span>
    </div>
    <div className="motion-body">
      <div className="chart-wrap"><Chart samples={trace}/><div className="chart-time"><span>{trace.length?clock(trace[0].time):'—'}</span><span>{trace.length?clock(trace.at(-1)!.time):'—'}</span></div></div>
      <div className="axes">
        {[{name:'ACC',units:'м/с²',values:imu?.accel_mps2},{name:'GYRO',units:'°/с',values:imu?.gyro_dps}].map(metric=><div key={metric.name}>
          <span>{metric.name} <small>{metric.units}</small></span>
          {['X','Y','Z'].map((axis,i)=><div key={axis}><small>{axis}</small><b>{number(metric.values?.[i],2)}</b></div>)}
        </div>)}
      </div>
    </div>
  </section>
}

function IncidentDetail({event, acknowledge}:{event:Incident;acknowledge:()=>void}) {
  const replay=event.evidence.trace??[]
  const [index,setIndex]=useState(Math.max(0,replay.length-1))
  const sample=replay[index]
  const evidenceFields: Record<string,string> = {
    device_id:'Устройство',seq:'Пакет / кадр',fix_seq:'GPS фикс',hdop:'HDOP',satellites:'Спутники',
    distance_m:'От центра, м',radius_m:'Радиус, м',buffer_m:'Буфер, м',observations:'Подтверждений',
    dwell_s:'Выдержка, с',duration_s:'Длительность, с',limit_s:'Порог, с',threshold:'Порог движения',
    gap_ms:'Разрыв, мс',motion:'Индекс движения',size_px:'Маркер, px',boot_id:'Сеанс тега',
  }
  const position=event.evidence.position
  return <div className="dialog-body">
    <div className="incident-detail-title"><span className="chip amber">{sources[event.source]??event.source}</span><span className="muted">{clock(event.time)}</span></div>
    <h3>{eventNames[event.type]??event.type}</h3><p>{event.reason}</p>
    {event.evidence.demo===true&&<p className="amber">Ускоренный порог для демонстрации</p>}
    <dl className="evidence-grid">{Object.entries(evidenceFields).filter(([key])=>event.evidence[key]!=null).map(([key,label])=>
      <div key={key}><dt>{label}</dt><dd>{String(event.evidence[key])}</dd></div>
    )}</dl>
    {position != null && typeof position==='object' && <p className="mono">{'lat' in position
      ? `GPS ${number((position as GpsPoint).lat,5)}, ${number((position as GpsPoint).lon,5)}`
      : `Камера X ${String((position as {x_m:number}).x_m.toFixed(2))} м · Y ${String((position as {y_m:number}).y_m.toFixed(2))} м`}</p>}
    {replay.length>1&&<div className="incident-replay">
      <h4>Измерения до события</h4><Chart samples={replay} highlight={index}/>
      <input aria-label="Время измерения" type="range" min="0" max={replay.length-1} value={index} onChange={e=>setIndex(e.target.valueAsNumber)}/>
      {sample&&<p className="mono">{clock(sample.time)} · индекс {number(sample.motion,2)} · крен {number(sample.roll)}° · тангаж {number(sample.pitch)}°</p>}
    </div>}
    {!event.ack&&<button className="primary" onClick={acknowledge}>Подтвердить просмотр</button>}
  </div>
}

function App() {
  const {state,connected,status}=useStation()
  const [page,setPage]=useState<'mission'|'flock'>('mission')
  const [mode,setMode]=useState<'outdoor'|'indoor'>('outdoor')
  const [dialog,setDialog]=useState<'fence'|'camera'|'usb'|'settings'|'twin'|'diagnostics'|null>(null)
  const [showcase,setShowcase]=useState(false)
  const [incident,setIncident]=useState<Incident|null>(null)
  const [cameraMounted,setCameraMounted]=useState(false)
  const [picking,setPicking]=useState(false)
  const [error,setError]=useState('')
  const [draft,setDraft]=useState({a:0,b:0,r:80})
  const [setting,setSetting]=useState({field_seconds:900,motion_threshold:.22,demo:false})
  const [ports,setPorts]=useState<{port:string;description:string}[]>([])
  const [port,setPort]=useState('')
  const [sound,setSound]=useState(false)
  const [mapLines,setMapLines]=useState<GpsPoint[][]>([])
  const mapImport=useRef<HTMLInputElement>(null)
  const audio=useRef<AudioContext|null>(null)
  const announced=useRef(new Set<string>())
  const outdoor=mode==='outdoor'
  const demo=state?.mode==='simulation'
  const laptopPosition=state?.position_source==='laptop'
  const imuFresh=status==='live'&&Boolean(state?.packet?.imu.valid)
  const vision=state?.vision
  const confirmed=connected&&(outdoor?state?.gps_status==='fix':vision?.status==='tracked')
  const lastGps=state?.position
  const origin=state?.fence??state?.route[0]??lastGps??mapLines[0]?.[0]??null
  const projection=111320*Math.max(.0001,Math.cos((origin?.lat??0)*Math.PI/180))
  const project=(point:GpsPoint)=>({x:(((point.lon-(origin?.lon??0)+540)%360)-180)*projection,y:(point.lat-(origin?.lat??0))*111132})
  const point=outdoor ? lastGps ? project(lastGps) : null : confirmed&&vision?.position ? {x:vision.position.x_m,y:vision.position.y_m} : null
  const route=outdoor ? (state?.route??[]).map(project) : (vision?.route??[]).map(p=>({x:p.x_m,y:p.y_m}))
  const rawZone=outdoor?state?.fence:vision?.fence
  let zone: Zone|null=null
  if (rawZone) zone={...('lat' in rawZone?project(rawZone):{x:rawZone.x_m,y:rawZone.y_m}),radius_m:rawZone.radius_m}
  const outside=outdoor?state?.outside:vision?.outside
  const sourceName=state ? sources[state.mode] : 'Тег'
  const positionStatus=!connected?'Данные устарели':!outdoor?cameraLabels[vision?.status??'uncalibrated']:
    laptopPosition&&state?.gps_status==='poor'?'Приблизительная позиция':gpsLabels[state?.gps_status??'no_fix']

  useEffect(()=>{
    const events=state?.events??[]
    if (!connected) return
    const fresh=events.filter(e=>!announced.current.has(e.id)&&Date.now()-Date.parse(e.time)<3500)
    events.forEach(e=>announced.current.add(e.id))
    if (!sound||!fresh.some(e=>['boundary','activity','inactivity','offline'].includes(e.type))) return
    const context=audio.current
    if (!context || context.state!=='running') return
    const oscillator=context.createOscillator(), gain=context.createGain()
    oscillator.frequency.value=650
    gain.gain.setValueAtTime(.13,context.currentTime)
    gain.gain.exponentialRampToValueAtTime(.001,context.currentTime+.4)
    oscillator.connect(gain).connect(context.destination)
    oscillator.start()
    oscillator.stop(context.currentTime+.42)
  },[state?.events,sound,connected])

  async function act(fn:()=>Promise<unknown>) {
    setError('')
    try {await fn()} catch(err) {setError(err instanceof Error?err.message:String(err))}
  }
  function fenceDialog(current=false) {
    if (outdoor) {
      const center=current&&confirmed?lastGps:state?.fence??lastGps
      setDraft({a:center?.lat??NaN,b:center?.lon??NaN,r:state?.fence?.radius_m??80})
    } else {
      const center=current&&confirmed?vision?.position:vision?.fence??vision?.position
      setDraft({a:center?.x_m??(vision?.calibration?.width_m??0)/2,b:center?.y_m??(vision?.calibration?.height_m??0)/2,r:vision?.fence?.radius_m??.22})
    }
    setDialog('fence')
  }
  function saveFence() {
    void act(async()=>{
      await request(outdoor?'/api/fence':'/api/vision/fence','PUT',
        outdoor?{lat:draft.a,lon:draft.b,radius_m:draft.r}:{x_m:draft.a,y_m:draft.b,radius_m:draft.r})
      setDialog(null)
    })
  }
  function place(pointOnMap:Point) {
    setPicking(false)
    const longitude=((pointOnMap.x/projection+(origin?.lon??0)+540)%360)-180
    setDraft(outdoor?{a:Number(((origin?.lat??0)+pointOnMap.y/111132).toFixed(7)),b:Number(longitude.toFixed(7)),r:zone?.radius_m??80}
      :{a:Number(pointOnMap.x.toFixed(3)),b:Number(pointOnMap.y.toFixed(3)),r:zone?.radius_m??.22})
    setDialog('fence')
  }
  function resizeZone(radius:number) {
    if (!rawZone || !connected) return
    const r=Math.min(outdoor?10000:30,Math.max(outdoor?20:.08,radius))
    void act(()=>request(outdoor?'/api/fence':'/api/vision/fence','PUT',{...rawZone,radius_m:Number(r.toFixed(outdoor?1:3))}))
  }

  const latest=state?.packet
  const alert=activeAlert(state,connected,!outdoor)
  const alarmEvent=alert&&state?.events.find(e=>e.type===alert.type&&e.source===alert.source)
  const roll=latest?.imu.roll_deg??0
  const pitch=latest?.imu.pitch_deg??0
  const twinProps={acceleration:demo?simulatedTwinAcceleration(roll,pitch):latest?.imu.accel_mps2,
    gyro:latest?.imu.gyro_dps,uptime:latest?.uptime_ms,boot:latest?.boot_id,fresh:imuFresh,simulated:demo}
  return <div className={'station'+(showcase&&page==='mission'?' showcase':'')}>
    <header className="topbar">
      <div className="brand"><span className="brand-icon"><Mountain/></span><div><strong>KoichuGuard</strong><span>ПОЛЕВАЯ СТАНЦИЯ</span></div></div>
      <nav aria-label="Разделы"><button aria-pressed={page==='mission'&&!showcase} onClick={()=>{setPage('mission');setShowcase(false)}}>Оперативный экран</button><button aria-pressed={page==='mission'&&showcase} onClick={()=>{setPage('mission');setShowcase(true)}}>Режим показа</button><button aria-pressed={page==='flock'} onClick={()=>setPage('flock')}>Flock Lab</button></nav>
      <div className="header-actions">
        <span className={`link-status ${status==='live'?'good':status==='backend_lost'||status==='offline'?'critical':'amber'}`} role="status">
          <i/>{status==='live'&&demo?'Симуляция активна':statuses[status]}
        </span>
        <button aria-pressed={sound} aria-label="Звук тревог" onClick={()=>{
          if (!sound) {audio.current??=new AudioContext();void audio.current.resume()}
          setSound(!sound)
        }}>{sound?'Звук вкл.':'Звук выкл.'}</button>
        <button aria-label="На весь экран" onClick={()=>void act(()=>document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen())}>⛶</button>
      </div>
    </header>
    {page==='flock'?<Flock/>:<main className="mission">
      <FieldSummary state={state} connected={connected} outdoor={outdoor} openDiagnostics={()=>setDialog('diagnostics')}
        openEvent={id=>void act(async()=>setIncident(await request<Incident>(`/api/events/${id}`)))}/>
      <div className="command-bar">
        <div><h1>{showcase?'Метка в движении':'Оперативный экран'}</h1><span className="muted">{showcase?`${sourceName} · ${outdoor?'Координаты GNSS':'Оптическое позиционирование ArUco'}`:'Координаты, движение и события стада'}</span></div>
        <div className="command-controls">
          <div className="segmented" aria-label="Источник телеметрии">
            <button disabled={!connected} aria-pressed={state?.mode==='wifi'} onClick={()=>void act(()=>request('/api/source','POST',{mode:'wifi'}))}>Wi-Fi тег</button>
            <button disabled={!connected} aria-pressed={state?.mode==='serial'} onClick={()=>{setDialog('usb');void act(async()=>setPorts(await request('/api/ports')))}}>USB</button>
            <button disabled={!connected} aria-pressed={demo} onClick={()=>void act(()=>request('/api/source','POST',{mode:'simulation'}))}>Симуляция</button>
          </div>
          <button className="diag-trigger" onClick={()=>setDialog('diagnostics')}>Диагностика</button>
          <button className="alarm-settings" aria-label="Порог неподвижности" disabled={!connected} onClick={()=>{if(state)setSetting(state.inactivity);setDialog('settings')}}>Настройки тревог</button>
        </div>
      </div>
      {showcase&&alert&&<section className="alarm-banner" role="alert">
        <span className="alarm-symbol" aria-hidden="true">!</span><div><small>{sources[alert.source]} · Тревога</small><strong>{eventNames[alert.type]}</strong></div>
        {alarmEvent&&<button onClick={()=>void act(async()=>setIncident(await request<Incident>(`/api/events/${alarmEvent.id}`)))}>Показать причину</button>}
      </section>}
      <div className="mission-grid">
        <section className="panel map-panel" id="field-map">
          <div className="panel-head map-head">
            <div><h2>Позиция и геозона</h2><p>{outdoor?'На улице · GNSS':'В помещении · поверхность в метрах'}</p></div>
            <div className="segmented" aria-label="Режим позиционирования">
              <button aria-pressed={outdoor} onClick={()=>{setMode('outdoor');setPicking(false)}}>GPS</button>
              <button aria-pressed={!outdoor} onClick={()=>{setMode('indoor');setPicking(false)}}>Камера</button>
            </div>
          </div>
          <div className="map-toolbar">
            <span className={`chip ${confirmed?'good':'amber'}`}>{demo&&outdoor?'ДЕМО · ':''}{positionStatus}</span>
            <div>
              {!outdoor&&<button onClick={()=>{setCameraMounted(true);setDialog('camera')}}>Камера и калибровка</button>}
              {outdoor&&<><input hidden ref={mapImport} type="file" accept=".geojson,.json" onChange={event=>{
                const file=event.target.files?.[0]
                event.target.value=''
                if (file) void act(async()=>{
                  if (file.size>1_000_000) throw new Error('Размер файла карты должен быть до 1 МБ.')
                  setMapLines(readMapLines(await file.text()))
                })
              }}/><button onClick={()=>mapLines.length?setMapLines([]):mapImport.current?.click()}>{mapLines.length?'Убрать карту':'Загрузить карту'}</button></>}
              <button disabled={!connected||(!outdoor&&!vision?.calibration)} onClick={()=>fenceDialog()}>Настроить зону</button>
              <button disabled={!connected||!confirmed} onClick={()=>fenceDialog(true)}>Сделать позицию центром</button>
              <button disabled={!connected||(outdoor?!origin:!vision?.calibration)} aria-pressed={picking} onClick={()=>setPicking(!picking)}>Центр на карте</button>
            </div>
          </div>
          <Map key={`${mode}/${state?.session_id}/${outdoor&&!origin?'overview':'tracking'}`} zone={zone} location={point} route={route} confirmed={confirmed} approximate={outdoor&&laptopPosition&&!!lastGps&&!confirmed} outside={Boolean(outside)}
            onInspect={()=>{if(outdoor)setDialog('diagnostics');else {setCameraMounted(true);setDialog('camera')}}}
            bounds={outdoor?null:vision?.calibration} indoor={!outdoor} geoOrigin={outdoor?origin:null} picking={picking} onPick={place} onResizeZone={resizeZone}
            mapLines={outdoor?mapLines.map(line=>line.map(project)):undefined} />
          <footer className="map-readouts">
            <div><span>{outdoor?'ШИРОТА / ДОЛГОТА':'ЛОКАЛЬНЫЕ X / Y'}</span><strong>{outdoor&&lastGps
              ? `${number(lastGps.lat,5)}°, ${number(lastGps.lon,5)}°`
              : !outdoor&&confirmed&&vision?.position ? `${number(vision.position.x_m,2)} / ${number(vision.position.y_m,2)} м`:'—'}</strong></div>
            <div><span>ВОЗРАСТ ПОЗИЦИИ</span><strong>{connected?age(outdoor?state?.fix_age_ms:vision?.age_ms):'—'}</strong></div>
            <div><span>{outdoor?laptopPosition?'ТОЧНОСТЬ':'HDOP / СПУТНИКИ':'РАЗМЕР МАРКЕРА'}</span><strong>{outdoor&&laptopPosition?
              lastGps?.accuracy_m?`±${lastGps.accuracy_m>=1000?`${number(lastGps.accuracy_m/1000)} км`:`${number(lastGps.accuracy_m,0)} м`}`:'—':
              outdoor&&status==='live'?`${number(latest?.gps.hdop)} / ${number(latest?.gps.satellites,0)}`:!outdoor&&confirmed?`${number(vision?.size_px,0)} px`:'—'}</strong></div>
            <div><span>ГЕОЗОНА</span><strong className={confirmed&&outside?'critical':''}>{zone?`${number(zone.radius_m,outdoor?0:2)} м · ${confirmed?(outside?'За границей':'Внутри'):'Позиция неизвестна'}`:'Не задана'}</strong></div>
          </footer>
        </section>
        <aside className="side-panel">
          <section className="panel device-panel" id="field-twin">
            <div className="panel-head"><div><h2>Цифровой двойник</h2><p>{latest?.device_id??'TAG-01'} · Макет корпуса · {sourceName}</p></div>
              <button onClick={()=>setDialog('twin')}>Развернуть</button></div>
            <Twin key={state?.session_id} {...twinProps} paused={Boolean(dialog||incident)}/>
            <div className="device-readout" title={state?.error??undefined}><span>Пакет <b>{latest?.seq??'—'}</b></span><span>Возраст <b>{connected?age(state?.age_ms):'—'}</b></span></div>
          </section>
          <section className="panel incident-panel">
            <div className="panel-head"><div><h2>Журнал событий</h2><p>Причина и измерения</p></div><span className="chip">{state?.events.length??0}</span></div>
            <div className="incident-list" aria-label="События">
              {(state?.events??[]).length===0&&<p className="muted empty">В этой сессии событий пока нет.</p>}
              {state?.events.map(event=><button className="incident" key={event.id} onClick={()=>void act(async()=>setIncident(await request<Incident>(`/api/events/${event.id}`)))}>
                <i className={['return','recovered','motion_recovered'].includes(event.type)?'recovery':event.type==='offline'?'danger':''}/>
                <span><b>{eventNames[event.type]??event.type}</b><small>{sources[event.source]??event.source}{event.ack?' · просмотрено':''}</small></span>
                <time>{clock(event.time)}</time>
              </button>)}
            </div>
          </section>
        </aside>
        <Motion state={state} live={status==='live'}/>
      </div>
      {demo&&<div className="demo-bar"><span className="chip amber">СИМУЛЯЦИЯ</span>{Object.entries(scenarios).map(([id,label])=>
        <button key={id} disabled={!connected} aria-pressed={state?.scenario===id} onClick={()=>void act(()=>request('/api/scenario','POST',{scenario:id}))}>{label}</button>)}</div>}
      {!demo&&state?.inactivity.demo&&<div className="demo-bar"><span className="chip amber">ДЕМО-ПОРОГ НЕПОДВИЖНОСТИ · 8 С</span></div>}
    </main>}
    {error&&<button className="error-toast" onClick={()=>setError('')} role="alert">{error} · ×</button>}
    {dialog==='diagnostics'&&<Dialog title="Диагностика оборудования" wide onClose={()=>setDialog(null)}><Diagnostics key={state?.session_id} state={state} connected={connected}/></Dialog>}
    {cameraMounted&&<Dialog title="Камера и плоскость ArUco" wide hidden={dialog!=='camera'} onClose={()=>setDialog(null)}>
      <Camera vision={vision} connected={connected}/>
    </Dialog>}
    {dialog==='fence'&&<Dialog title={outdoor?'Геозона GPS':'Геозона камеры'} onClose={()=>setDialog(null)}>
      <form className="dialog-body" onSubmit={e=>{e.preventDefault();saveFence()}}>
        <div className="form-grid">
          <label>{outdoor?'Широта':'X, м'}<input type="number" step="any" required min={outdoor?-90:0} max={outdoor?90:vision?.calibration?.width_m} value={Number.isFinite(draft.a)?draft.a:''} onChange={e=>setDraft({...draft,a:e.target.valueAsNumber})}/></label>
          <label>{outdoor?'Долгота':'Y, м'}<input type="number" step="any" required min={outdoor?-180:0} max={outdoor?180:vision?.calibration?.height_m} value={Number.isFinite(draft.b)?draft.b:''} onChange={e=>setDraft({...draft,b:e.target.valueAsNumber})}/></label>
          <label>Радиус, м<input type="number" step="any" required min={outdoor?20:.08} max={outdoor?10000:30} value={Number.isFinite(draft.r)?draft.r:''} onChange={e=>setDraft({...draft,r:e.target.valueAsNumber})}/></label>
        </div>
        <p className="muted">{outdoor?'GPS подтверждает выход по двум разным фиксам за радиусом и буфером 8 м.':'Камера подтверждает пересечение по серии кадров за границей и буфером 4 см.'}</p>
        <button className="primary" disabled={!connected}>Сохранить геозону</button>
      </form>
    </Dialog>}
    {dialog==='usb'&&<Dialog title="Подключить тег по USB" onClose={()=>setDialog(null)}>
      <form className="dialog-body" onSubmit={e=>{e.preventDefault();void act(async()=>{await request('/api/source','POST',{mode:'serial',port});setDialog(null)})}}>
        <label>COM порт<input list="serial-ports" value={port} required pattern="[Cc][Oo][Mm][0-9]+" placeholder="COM3" onChange={e=>setPort(e.target.value)}/></label>
        <datalist id="serial-ports">{ports.map(p=><option key={p.port} value={p.port}>{p.description}</option>)}</datalist>
        <p className="muted">Скорость 115200. Перед подключением закройте Serial Monitor в Arduino IDE.</p>
        <button className="primary" disabled={!connected}>Подключить</button>
      </form>
    </Dialog>}
    {dialog==='settings'&&<Dialog title="Порог неподвижности" onClose={()=>setDialog(null)}>
      <form className="dialog-body" onSubmit={e=>{e.preventDefault();void act(async()=>{await request('/api/inactivity','PUT',setting);setDialog(null)})}}>
        <div className="form-grid">
          <label>Полевой порог, с<input type="number" required min="60" max="86400" value={setting.field_seconds} onChange={e=>setSetting({...setting,field_seconds:e.target.valueAsNumber})}/></label>
          <label>Индекс движения<input type="number" required min=".01" max="2" step=".01" value={setting.motion_threshold} onChange={e=>setSetting({...setting,motion_threshold:e.target.valueAsNumber})}/></label>
        </div>
        <label className="checkbox"><input type="checkbox" checked={setting.demo} onChange={e=>setSetting({...setting,demo:e.target.checked})}/> Ускоренный демопорог 8 с</label>
        <button className="primary" disabled={!connected}>Сохранить настройки</button>
      </form>
    </Dialog>}
    {dialog==='twin'&&<Dialog title="Цифровой двойник · конструкция прототипа" wide onClose={()=>setDialog(null)}><Twin key={state?.session_id} {...twinProps} expanded/></Dialog>}
    {incident&&<Dialog title="Разбор события" wide onClose={()=>setIncident(null)}><IncidentDetail key={incident.id} event={incident}
      acknowledge={()=>void act(async()=>{const event=await request<Incident>(`/api/events/${incident.id}/ack`,'POST');setIncident(event)})}/></Dialog>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App/>)
