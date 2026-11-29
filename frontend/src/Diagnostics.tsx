import {useEffect, useState} from 'react'
import {age, request, sources, type Station} from './station'

type Report = {
  bytes:number; passed:number; failed:number; baud:number; byte_age_ms:number|null; sentence_age_ms:number|null
  satellites_used:number|null; imu_address:number; oled_address:number; display_enabled:boolean; lines:string[]
}
type Reply = {session_id:string; age_ms:number|null; report:Report|null}

function Health({name,value,detail,ok}:{name:string;value:string;detail:string;ok:boolean}) {
  return <div className="health-row"><div><h3>{name}</h3><p>{detail}</p></div><span className={'chip '+(ok?'good':'amber')}>{value}</span></div>
}

export function useDiagnostics(state:Station|null, connected:boolean) {
  const [reply,setReply]=useState<Reply|null>(null)
  const id=state?.session_id
  const mode=state?.mode
  useEffect(()=>{
    setReply(null)
    if (!connected || !id || mode==='simulation') return
    const controller=new AbortController()
    let timer:number|undefined
    async function read() {
      try {
        const next=await request<Reply>('/api/diagnostics','GET',undefined,controller.signal)
        if (!controller.signal.aborted) setReply(next.session_id===id?next:null)
      } catch {if(!controller.signal.aborted)setReply(null)}
      if(!controller.signal.aborted) timer=window.setTimeout(read,1600)
    }
    void read()
    return ()=>{controller.abort();window.clearTimeout(timer)}
  },[connected,id,mode])
  return connected&&reply?.session_id===id?reply:null
}

export function gpsSignal(reply:Reply|null) {
  if (!reply?.report) return 'unknown'
  const recent=(ms:number|null)=>ms!=null&&ms+(reply.age_ms??0)<4000
  if (!recent(reply.report.byte_age_ms)) return 'silent'
  return recent(reply.report.sentence_age_ms)?'valid':'unreadable'
}

export function Diagnostics({state,connected}:{state:Station|null;connected:boolean}) {
  const reply=useDiagnostics(state,connected)
  const [held,setHeld]=useState<string[]|null>(null)
  const report=reply?.report
  const mode=state?.mode
  const live=connected&&state?.status==='live'
  const gps=live&&state?.gps_status==='fix'
  const imu=live&&Boolean(state?.packet?.imu.valid)
  if(mode==='simulation') return <div className="dialog-body"><h3>Сейчас выбран симулятор</h3><p>Подключите тег по USB или Wi-Fi на оперативном экране. Здесь появятся измерения с платы и строки приёмника NEO-M8N.</p></div>
  const signal=gpsSignal(reply)
  const uart=signal==='valid'||signal==='unreadable'
  const nmea=signal==='valid'
  const qualityIssue=live&&(state?.gps_status==='poor'||state?.gps_status==='no_quality')
  const uartAdvice=!report?'Ожидаем диагностический отчёт. Если телеметрия уже идёт, проверьте версию прошивки.':
    !uart?'Проверьте питание GPS, общую землю и провод от TX приёмника к GPIO0.':
    !nmea?'Байты приходят. Проверьте скорость UART и включён ли вывод NMEA.':
    gps?'Поступают корректные предложения и станция приняла координаты.':qualityIssue?'Координаты пришли, но HDOP отсутствует или вышел за допустимый диапазон (больше 0 и до 5). Проверьте GGA и обзор неба.':'Приёмник передаёт NMEA. Вынесите антенну под открытое небо и наблюдайте за GGA и GSV.'
  const address=(n:number)=>'0x'+n.toString(16).toUpperCase()
  const wifiAddress=state?.url?.split('/')[2] ?? '192.168.4.1'
  const wifiHint=wifiAddress==='192.168.4.1'?'Подключите ноутбук к сети JAYLOO-TAG-01.':
    'Проверьте, что ноутбук и метка подключены к одной точке доступа.'
  return <div className="dialog-body hardware-diagnostics">
    <Health name={mode?sources[mode]:'Подключение'} value={live?'Пакеты идут':'Ожидание'} ok={live}
      detail={!connected?'Нет связи с сервером станции.':mode==='serial'?'USB CDC · 115200 бод. Закройте Serial Monitor и выберите порт платы.':`Адрес метки · ${wifiAddress}. ${wifiHint}`}/>
    <Health name="NEO-M8N · UART" value={!report?'Нет отчёта':!uart?'Нет свежих байтов':!nmea?'Байты без NMEA':gps?'Фикс принят':qualityIssue?'Проверить HDOP':'Поиск фикса'} ok={!!report&&nmea&&gps} detail={uartAdvice}/>
    <Health name="Датчик движения · I²C" value={imu?'Измеряет':live?'Нет данных':'Ожидание'} ok={imu}
      detail={imu?`Наклон поступает с тега${report?.imu_address?' · '+address(report.imu_address):''}. Медленно наклоните плату по двум осям.`:'Проверьте 3V3, землю, SDA 5 и SCL 6. После исправления проводки включите тег заново и подержите неподвижно.'}/>
    <Health name="Встроенный OLED" value={!report?'Нет отчёта':report.oled_address?address(report.oled_address):'Нет ответа'} ok={Boolean(report?.oled_address)}
      detail={report?.oled_address?`Адрес отвечает на I²C. Вывод ${report.display_enabled?'включён':'выключен в config.h'}. Изображение проверьте глазами.`:'Проверьте адрес сканером и рамку 72 × 40 на экране платы.'}/>
    {report&&<><dl className="diag-metrics">{[
      ['Байт UART',report.bytes],['Верных сумм',report.passed],['Ошибок суммы',report.failed],
      ['Спутников в решении',report.satellites_used??'—'],['Скорость UART',report.baud],['Возраст байта',report.byte_age_ms==null?'—':age(report.byte_age_ms+(reply?.age_ms??0))],
      ].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <div className="nmea-head"><h3>Сырые строки NMEA</h3><button aria-pressed={held!==null} onClick={()=>setHeld(held?null:[...report.lines])}>{held?'Продолжить':'Зафиксировать строки'}</button></div>
      <pre className="nmea-log">{(held??report.lines).join('\n')||'Ожидаем строку, начинающуюся с $.'}</pre>
      <p className="muted">GGA содержит качество фикса и число спутников в решении. GSV перечисляет видимые спутники. В RMC статус A означает валидное решение, V — недействительное.</p>
    </>}
  </div>
}
