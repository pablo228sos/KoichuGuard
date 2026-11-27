import {useEffect, useRef, useState} from 'react'
import {number, request, type Station} from './station'

type FrameProcessor = new (options:{track:MediaStreamTrack; maxBufferSize:number})=>{readable:ReadableStream<VideoFrame>}

export function Camera({vision, connected}: {vision: Station['vision'] | undefined; connected: boolean}) {
  const video = useRef<HTMLVideoElement>(null)
  const capture = useRef({width:0,height:0})
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [stream, setStream] = useState<MediaStream|null>(null)
  const active = useRef<MediaStream|null>(null)
  const alive = useRef(true)
  const [selected,setSelected] = useState('')
  const [points,setPoints] = useState<[number,number][]>([])
  const [width,setWidth] = useState(.9)
  const [height,setHeight] = useState(.6)
  const [error,setError] = useState('')
  const [opening,setOpening] = useState(false)
  const [frameSize,setFrameSize] = useState({width:0,height:0})
  const [verification,setVerification] = useState('')
  const [reference,setReference] = useState<'center'|'quarter'>('center')

  useEffect(() => {
    alive.current = true
    navigator.mediaDevices?.enumerateDevices().then(items=>setDevices(items.filter(d=>d.kind==='videoinput'))).catch(()=>{})
    return () => { alive.current=false; active.current?.getTracks().forEach(track=>track.stop()) }
  },[])

  useEffect(() => {
    if (!stream || !video.current) return
    const preview=video.current
    preview.srcObject=stream
    const canvas=typeof OffscreenCanvas==='function'?new OffscreenCanvas(1,1):document.createElement('canvas')
    const context=canvas.getContext('2d',{willReadFrequently:true})
    const controller = new AbortController()
    let timer: number | undefined
    let previousTime=-1
    const track=stream.getVideoTracks()[0]
    const Processor=(window as Window & {MediaStreamTrackProcessor?:FrameProcessor}).MediaStreamTrackProcessor
    let reader:ReadableStreamDefaultReader<VideoFrame>|undefined
    let worker:Worker|undefined
    const ended=()=>{setStream(null);setVerification('');setError('Камера отключилась. Подключите её и повторите калибровку.')}
    track?.addEventListener('ended',ended)
    if(Processor&&track&&connected) {
      try {
        const frames=new Processor({track,maxBufferSize:1}).readable
        if(typeof OffscreenCanvas==='function'&&typeof Worker==='function') {
          worker=new Worker(new URL('./cameraWorker.ts',import.meta.url),{type:'module'})
          worker.onmessage=({data})=>{
            if(data.error) setError(data.error)
            else if(data.width&&data.height) {capture.current=data;setFrameSize(data)}
          }
          worker.onerror=()=>setError('Обработчик камеры остановился. Подключите камеру заново.')
          worker.postMessage(frames,[frames])
          return ()=>{worker?.terminate();track.removeEventListener('ended',ended)}
        }
        reader=frames.getReader()
      } catch {worker?.terminate()} // A browser without transferable streams can still use the video element.
    }
    function schedule() {
      if (controller.signal.aborted) return
      timer=window.setTimeout(()=>void send(),110)
    }
    async function send() {
      if (controller.signal.aborted) return
      let frame:VideoFrame|undefined
      try {
        if (!context || !connected || track?.muted || track?.readyState!=='live') return
        if(reader) {
          const result=await reader.read()
          if(result.done) return
          frame=result.value
        }
        const stamp=frame?.timestamp??preview.getVideoPlaybackQuality?.().totalVideoFrames??preview.currentTime
        if(controller.signal.aborted||stamp===previousTime||(!frame&&preview.readyState<2)) return
        previousTime=stamp
        const w=frame?.displayWidth??preview.videoWidth, h=frame?.displayHeight??preview.videoHeight
        if(!w||!h) return
        const ratio=Math.min(1,960/Math.max(w,h))
        const dimensions={width:Math.round(w*ratio),height:Math.round(h*ratio)}
        if (capture.current.width !== dimensions.width || capture.current.height !== dimensions.height) {
          capture.current=dimensions
          setFrameSize(dimensions)
        }
        if(canvas.width!==dimensions.width) canvas.width=dimensions.width
        if(canvas.height!==dimensions.height) canvas.height=dimensions.height
        context.drawImage(frame??preview,0,0,canvas.width,canvas.height)
        const jpeg='convertToBlob' in canvas
          ? await canvas.convertToBlob({type:'image/jpeg',quality:.72})
          : await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/jpeg',.72))
        if (jpeg && !controller.signal.aborted) {
          await request('/api/vision/frame','POST',jpeg,controller.signal)
        }
      } catch(err) {
        if(!controller.signal.aborted)setError(err instanceof Error?err.message:String(err))
      } finally {frame?.close();schedule()}
    }
    void send()
    return () => {
      controller.abort();window.clearTimeout(timer)
      if(reader) void reader.cancel().catch(()=>{})
      track?.removeEventListener('ended',ended)
    }
  },[stream,connected])

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia) {setError('Доступ к камере требует localhost и разрешения браузера.');return}
    setOpening(true)
    setError('')
    setVerification('')
    active.current?.getTracks().forEach(track=>track.stop())
    active.current=null
    setStream(null)
    setPoints([])
    setFrameSize({width:0,height:0})
    capture.current={width:0,height:0}
    try {
      const next=await navigator.mediaDevices.getUserMedia({
        video:{deviceId:selected?{exact:selected}:undefined,width:{ideal:960},height:{ideal:540}},
        audio:false,
      })
      if (!alive.current) {next.getTracks().forEach(track=>track.stop());return}
      active.current=next
      try {await request('/api/vision/calibration','DELETE')}
      catch (err) {next.getTracks().forEach(track=>track.stop());throw err}
      if (!alive.current) {next.getTracks().forEach(track=>track.stop());return}
      setPoints([])
      setStream(next)
      const candidates=await navigator.mediaDevices.enumerateDevices()
      setDevices(candidates.filter(d=>d.kind==='videoinput'))
      setSelected(next.getVideoTracks()[0].getSettings().deviceId??'')
    } catch (err) {
      setError(err instanceof Error?err.message:String(err))
    } finally {setOpening(false)}
  }

  async function calibrate() {
    setError('')
    setVerification('')
    try {
      await request('/api/vision/calibration','PUT',{
        points,width_m:width,height_m:height,frame_width:frameSize.width,frame_height:frameSize.height,
      })
    } catch(err) {setError(err instanceof Error?err.message:String(err))}
  }

  return <div className="camera-content">
    <div className="camera-actions">
      <select aria-label="Камера" value={selected} onChange={e=>setSelected(e.target.value)}>
        <option value="">Камера по умолчанию</option>
        {devices.map((device,i)=><option key={device.deviceId||i} value={device.deviceId}>{device.label||`Камера ${i+1}`}</option>)}
      </select>
      <button className="primary" disabled={opening||!connected} onClick={start}>{stream?'Подключить камеру заново':'Включить камеру'}</button>
      {stream&&<button onClick={()=>{active.current?.getTracks().forEach(track=>track.stop());setStream(null)}}>Остановить</button>}
      <a href="/api/vision/marker" download="KoichuGuard-ArUco-0.png">Скачать маркер</a>
    </div>
    {error&&<p className="error" role="alert">{error}</p>}
    <div className="camera-preview" style={frameSize.width?{aspectRatio:frameSize.width/frameSize.height}:undefined}
      onClick={event=>{
        if (!stream || !frameSize.width || points.length===4) return
        const rect=event.currentTarget.getBoundingClientRect()
        setPoints([...points,[(event.clientX-rect.left)/rect.width,(event.clientY-rect.top)/rect.height]])
      }}>
      <video ref={video} autoPlay playsInline muted/>
      {!stream&&<span>Предпросмотр камеры</span>}
      {stream&&points.map(([x,y],i)=><b className="cal-point" key={i} style={{left:`${x*100}%`,top:`${y*100}%`}}>{i+1}</b>)}
      {stream&&vision?.pixel&&<b className="marker-point" style={{left:`${vision.pixel[0]*100}%`,top:`${vision.pixel[1]*100}%`}} />}
    </div>
    <p className="muted">Отметьте углы прямоугольника в кадре: верхний левый, верхний правый, нижний правый, нижний левый. Введите измеренные размеры поверхности.</p>
    <div className="camera-actions">
      <label>Ширина, м<input type="number" min=".06" step=".01" value={width} onChange={e=>setWidth(e.target.valueAsNumber)}/></label>
      <label>Глубина, м<input type="number" min=".06" step=".01" value={height} onChange={e=>setHeight(e.target.valueAsNumber)}/></label>
      <button disabled={!stream||!connected} onClick={async()=>{
        try {await request('/api/vision/calibration','DELETE');setPoints([]);setVerification('');setError('')}
        catch(err){setError(String(err))}
      }}>Сбросить калибровку</button>
      <button className="primary" disabled={!stream||points.length!==4||!connected} onClick={calibrate}>Калибровать ({points.length}/4)</button>
    </div>
    <p className="muted">{vision?.calibration ? `Плоскость ${number(vision.calibration.width_m,2)} × ${number(vision.calibration.height_m,2)} м.` : 'Калибровка ожидается.'} Печатайте квадрат маркера шириной 6–8 см и оставьте белое поле.</p>
    {stream&&connected&&vision?.calibration&&<div className="surface-check">
      <h3>Проверка линейкой</h3>
      <p>Отмерьте от левого нижнего угла <b>{number(vision.calibration.width_m*(reference==='center'?50:25))} см вправо</b> и <b>{number(vision.calibration.height_m*(reference==='center'?50:25))} см вверх</b>. Положите центр маркера на отметку.</p>
      <div className="camera-actions"><select aria-label="Контрольная отметка" value={reference} onChange={e=>{setReference(e.target.value as typeof reference);setVerification('')}}><option value="center">Центр поверхности</option><option value="quarter">Четверть поверхности</option></select>
      <button disabled={vision.status!=='tracked'||(vision.reference_samples??8)<8} onClick={async()=>{
        try {
          const r=await request<{within_tolerance:boolean;max_error_m:number;count:number}>(`/api/vision/check?reference=${reference}`)
          setVerification(`${r.within_tolerance?'В допуске':'Повторите калибровку'} · максимум ${number(r.max_error_m*100,1)} см за ${r.count} кадров (допуск 2 см).`)
        } catch(err){setVerification(err instanceof Error?err.message:String(err))}
      }}>Измерить ошибку</button></div>
      <p role="status">{vision.status!=='tracked'?'Центр маркера должен быть виден на плоскости.':verification||`Свежих кадров: ${vision.reference_samples??'—'}/8. Удерживайте маркер на отметке, затем нажмите «Измерить ошибку».`}</p>
    </div>}
  </div>
}
