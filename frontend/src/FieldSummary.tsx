import {useEffect, useState} from 'react'
import {gpsSignal, useDiagnostics} from './Diagnostics'
import {activeAlert, clock, eventNames, type Station} from './station'

export function FieldSummary({state, connected, outdoor, openDiagnostics, openEvent}: {
  state: Station | null
  connected: boolean
  outdoor: boolean
  openDiagnostics: () => void
  openEvent: (id: string) => void
}) {
  const [mobile, setMobile] = useState(()=>window.matchMedia('(max-width: 780px)').matches)
  useEffect(()=>{
    const query=window.matchMedia('(max-width: 780px)')
    const change=()=>setMobile(query.matches)
    query.addEventListener('change',change)
    return ()=>query.removeEventListener('change',change)
  },[])
  const gps=gpsSignal(useDiagnostics(state, mobile&&outdoor&&connected))
  if (!mobile) return null

  const live=connected&&state?.status==='live'
  const simulated=state?.mode==='simulation'
  const alarm=activeAlert(state, connected, !outdoor)
  const laptop=state?.position_source==='laptop'
  const approximate=outdoor&&connected&&laptop&&state?.gps_status==='poor'&&state.position
  const locationKnown=outdoor?connected&&(live||laptop)&&state?.gps_status==='fix':connected&&state?.vision.status==='tracked'
  const fence=outdoor?state?.fence:state?.vision.fence
  const outside=locationKnown&&fence&&(outdoor?state?.outside:state?.vision.outside)
  const zoneStatus=locationKnown?outside?'За пределами зоны':fence?'Внутри геозоны':'Позиция подтверждена':approximate?'Приблизительная позиция':'Позиция неизвестна'
  const positionDetail=locationKnown?fence?'Граница проверена по свежим данным.':'Задай геозону на карте.':
    !connected?'Ожидаем связь со станцией.':
    !outdoor?'На столе нужен видимый маркер и калибровка.':
    approximate?'Позиция ноутбука. Для проверки геозоны требуется более точное измерение.':
    laptop?'Ожидаем позицию ноутбука.':
    !live?'Ожидаем новые данные с метки.':
    simulated?'Ожидаем следующую точку симуляции.':
    state?.gps_status==='poor'||state?.gps_status==='no_quality'?'Точности GPS пока недостаточно для геозоны.':
    gps==='silent'?'GPS молчит. Проверь питание, GND и TX → GPIO0.':
    gps==='unreadable'?'GPS передаёт байты. Корректные строки пока не читаются.':
    gps==='valid'?'GPS передаёт данные и ищет спутниковый фикс.':'Ожидаем диагностику GPS.'
  const motionReady=live&&state?.packet?.imu.valid
  const recent=state?.trace.slice(-5)??[]
  const moving=motionReady&&recent.filter(sample=>sample.motion>=(state?.inactivity.motion_threshold??.22)).length>=3
  const motion=motionReady?state?.high_activity?'Резкое движение':state?.inactivity.active?'Долгая неподвижность':
    moving?'Метка движется':recent.length<5?'Собираем данные':'Сейчас спокойно':'Движение неизвестно'
  const event=alarm?state?.events.find(item=>item.type===alarm.type&&item.source===alarm.source):state?.events[0]
  const headline=!connected?'Нет связи со станцией':alarm?eventNames[alarm.type]:live?simulated?'Режим симуляции':'Метка на связи':'Ожидаем метку'

  return <section className="field-summary" aria-label="Сводка по метке">
    <header className="field-heading">
      <small>{state?.packet?.device_id??'KoichuGuard'}</small>
      <h2><i className={alarm?'danger':live?'ready':''}/>{headline}</h2>
    </header>
    <div className="field-rows">
      <div><span>Где метка</span><b className={outside?'critical':''}>{zoneStatus}</b><p>{positionDetail}</p></div>
      <div><span>Что происходит</span><b>{motion}</b><p>{motionReady?'Движение оценивается по датчикам метки.':'Ожидаем показания акселерометра и гироскопа.'}</p></div>
    </div>
    {connected&&event&&<button className="field-event" onClick={()=>openEvent(event.id)}><span>{eventNames[event.type]??event.type}</span><small>{clock(event.time)} ↗</small></button>}
    <nav aria-label="Быстрые действия"><a href="#field-map">Карта</a><a href="#field-twin">3D-ошейник</a><button onClick={openDiagnostics}>Диагностика</button></nav>
  </section>
}
