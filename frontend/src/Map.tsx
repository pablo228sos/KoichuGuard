import {useEffect, useRef, useState} from 'react'
import {number, type GpsPoint, type Point} from './station'

export type Zone = Point & {radius_m: number}
const BISHKEK_OVERVIEW = {lat:42.8745, lon:74.570}
type Bounds = {width_m: number; height_m: number}

export function Map({zone, location, route, outside, confirmed, approximate, bounds, indoor, geoOrigin, picking, onPick, onResizeZone, mapLines, onInspect}: {
  zone: Zone | null; location: Point | null; route: Point[]; outside: boolean; confirmed: boolean; approximate: boolean
  bounds?: Bounds | null; picking: boolean; onPick: (point: Point) => void
  onResizeZone: (radius: number) => void
  mapLines?: Point[][]
  indoor: boolean; geoOrigin: GpsPoint | null
  onInspect: () => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({x: 800, y: 540})
  const [manualView, setManualView] = useState<{center: Point; zoom: number} | null>(null)
  const drag = useRef<{x: number; y: number; center: Point; radius: boolean} | null>(null)
  const [draftRadius, setDraftRadius] = useState<number | null>(null)
  const center = manualView?.center ?? zone ?? (bounds ? {x: bounds.width_m/2, y: bounds.height_m/2} : location ?? {x:0,y:0})
  const baseScale = bounds
    ? Math.min(size.x / bounds.width_m, size.y / bounds.height_m) * .72
    : Math.min(size.x, size.y) / Math.max(180, (zone?.radius_m ?? 150) * 3.8)
  const zoom = manualView?.zoom ?? 1
  const scale = baseScale * zoom
  const project = (p: Point) => ({x: (p.x - center.x)*scale + size.x/2, y: (center.y - p.y)*scale + size.y/2})
  const unproject = (x: number, y: number) => ({x: (x-size.x/2)/scale+center.x, y: center.y-(y-size.y/2)/scale})
  const step = 10 ** Math.floor(Math.log10(95/scale))
  const gridPx = Math.max(16, step * scale)
  const anchor = project({x:0,y:0})
  const origin = project(zone ?? {x:0,y:0})
  const tag = location && project(location)
  const color = outside && confirmed ? '#fb938c' : '#67e4ad'
  const reference = geoOrigin ?? BISHKEK_OVERVIEW
  const preview = !indoor && !geoOrigin
  const eastMetres = 111320*Math.cos(reference.lat*Math.PI/180)
  const localCorner = (lat:number,lon:number)=>project({x:(lon-reference.lon)*eastMetres,y:(lat-reference.lat)*111132})
  const showBaseLayer = !indoor && !mapLines?.length
  const nw = showBaseLayer ? localCorner(42.878,74.565) : null
  const se = showBaseLayer ? localCorner(42.871,74.575) : null
  const showCity = nw && se && nw.x<size.x && se.x>0 && nw.y<size.y && se.y>0
  const planeOrigin = bounds && project({x:0,y:bounds.height_m})
  const zoomBy = (factor: number) => setManualView({center, zoom:Math.max(.15, Math.min(28,zoom*factor))})

  useEffect(() => {
    const element = host.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setSize({
      x: Math.max(1, entry.contentRect.width), y: Math.max(1, entry.contentRect.height),
    }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const element = host.current
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const box = element!.getBoundingClientRect()
      const x = event.clientX - box.left, y = event.clientY - box.top
      const point = unproject(x,y)
      const nextZoom = Math.max(.15, Math.min(28,zoom * (event.deltaY > 0 ? .85 : 1.18)))
      const nextScale = baseScale * nextZoom
      setManualView({zoom: nextZoom, center: {x: point.x-(x-size.x/2)/nextScale, y:point.y+(y-size.y/2)/nextScale}})
    }
    element?.addEventListener('wheel',wheel,{passive:false})
    return () => element?.removeEventListener('wheel',wheel)
  })

  return <div className={'map-body '+(picking?'picking':'')} ref={host}>
    <svg viewBox={`0 0 ${size.x} ${size.y}`} aria-label="Интерактивная карта" role="img"
      onPointerDown={event => {
        if (event.button !== 0) return
        const rect=event.currentTarget.getBoundingClientRect()
        if (picking) { onPick(unproject(event.clientX-rect.left,event.clientY-rect.top)); return }
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current={x:event.clientX,y:event.clientY,center,radius:(event.target as Element).classList.contains('radius-handle')}
      }}
      onPointerMove={event => {
        const start=drag.current
        if (!start) return
        if (start.radius && zone) {
          const rect=event.currentTarget.getBoundingClientRect()
          const point=unproject(event.clientX-rect.left,event.clientY-rect.top)
          setDraftRadius(Math.hypot(point.x-zone.x,point.y-zone.y))
        } else {
          setManualView({zoom,center:{x:start.center.x-(event.clientX-start.x)/scale,y:start.center.y+(event.clientY-start.y)/scale}})
        }
      }}
      onPointerUp={() => {
        if (drag.current?.radius && draftRadius !== null) onResizeZone(draftRadius)
        drag.current=null
        setDraftRadius(null)
      }}
      onPointerCancel={() => {drag.current=null;setDraftRadius(null)}}
    >
      <defs>
        <pattern id="map-grid" width={gridPx} height={gridPx} patternUnits="userSpaceOnUse" x={anchor.x % gridPx} y={anchor.y % gridPx}>
          <path d={`M${gridPx} 0H0V${gridPx}`} stroke="#72899b" strokeOpacity=".2" fill="none"/>
        </pattern>
        <radialGradient id="zone-glow"><stop stopColor={color} stopOpacity=".12"/><stop offset="1" stopColor={color} stopOpacity=".05"/></radialGradient>
      </defs>
      {showCity&&nw&&se&&<image href="/assets/bishkek.svg" x={nw.x} y={nw.y} width={se.x-nw.x} height={se.y-nw.y} preserveAspectRatio="none" />}
      <rect width={size.x} height={size.y} fill="url(#map-grid)" opacity={showCity?.42:1} />
      <path d={`M 0 ${anchor.y} H ${size.x} M ${anchor.x} 0 V ${size.y}`} stroke="#8498aa" strokeOpacity=".28" strokeDasharray="3 6" />
      {mapLines?.map((line,index)=><polyline key={index} points={line.map(point=>{const p=project(point);return `${p.x},${p.y}`}).join(' ')}
        stroke="#819eab" strokeOpacity=".66" strokeWidth="1.15" fill="none"/>)}
      {bounds && planeOrigin && <rect x={planeOrigin.x} y={planeOrigin.y} width={bounds.width_m*scale} height={bounds.height_m*scale} fill="#142737" fillOpacity=".6" stroke="#6a93ad" />}
      {zone && <g>
        <circle cx={origin.x} cy={origin.y} r={(draftRadius??zone.radius_m)*scale} fill="url(#zone-glow)" stroke={color} strokeWidth="1.5" strokeDasharray="5 5"/>
        <path d={`M${origin.x-6} ${origin.y}h12 M${origin.x} ${origin.y-6}v12`} stroke={color} />
        <circle className="radius-handle" cx={origin.x+(draftRadius??zone.radius_m)*scale} cy={origin.y} r="7" fill="#142027" stroke={color} strokeWidth="2" />
      </g>}
      {route.length > 1 && <polyline points={route.map(point => {const p=project(point);return `${p.x},${p.y}`}).join(' ')} stroke={color} strokeOpacity={confirmed?.6:.25} strokeWidth="2" fill="none"/>}
      {tag && <g opacity={confirmed ? 1 : .55}>
        <circle cx={tag.x} cy={tag.y} r="19" fill={color} fillOpacity=".12" />
        <circle cx={tag.x} cy={tag.y} r="8" fill={confirmed ? color : '#989fa5'} stroke="#122029" strokeWidth="2" />
        <text x={tag.x + 15} y={tag.y - 10} fill="#e0eae9" fontSize="10">{confirmed ? 'ПОЗИЦИЯ' : approximate?'ПРИМЕРНАЯ ПОЗИЦИЯ':'ПОСЛЕДНЯЯ ТОЧКА'}</text>
      </g>}
    </svg>
    {indoor&&!picking&&!location&&!zone&&!bounds&&<div className="map-empty"><div>
      <h3>Задайте плоскость стола</h3>
      <p>Камера определит положение маркера в метрах.</p>
      <button onClick={onInspect}>Настроить камеру</button>
    </div></div>}
    {preview&&<div className="map-preview-note"><span>Обзор Бишкека · ждём GPS</span><button onClick={onInspect}>Проверить GPS</button></div>}
    {picking && <div className="map-instruction">Щёлкните по карте, чтобы поставить центр</div>}
    <div className="compass">{indoor ? 'Y' : 'N'} <span>↑</span></div>
    <div className="map-actions">
      <button aria-label="Приблизить карту" onClick={()=>zoomBy(1.35)}>+</button>
      <button aria-label="Отдалить карту" onClick={()=>zoomBy(1/1.35)}>−</button>
      <button aria-label="Центрировать карту" onClick={()=>setManualView(null)}>⊙</button>
    </div>
    <div className="scale-mark" style={{width: step*scale}}><span>{number(step,step<1?2:0)} м</span></div>
    <div className="map-caption">{indoor ? 'ПЛОСКОСТЬ КАЛИБРОВКИ' : mapLines?.length?'ЛОКАЛЬНЫЙ GEOJSON':showCity?<><b>Бишкек</b> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a></>:'ЛОКАЛЬНАЯ СЕТКА · ВОСТОК / СЕВЕР'}</div>
  </div>
}
