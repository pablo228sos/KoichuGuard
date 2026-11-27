export type Vec = [number, number, number]
export type Point = {x: number; y: number}
export type GpsPoint = {lat: number; lon: number}
export type IndoorPoint = {x_m: number; y_m: number}
export type Sample = {time: string; motion: number; roll: number; pitch: number; accel: Vec; gyro: Vec}
export type Incident = {
  id: string; time: string; source: string; reason: string; type: string; ack: boolean
  evidence: Record<string, unknown> & {trace?: Sample[]}
}
export type Station = {
  mode: 'wifi' | 'serial' | 'simulation'; session_id: string
  status: 'live' | 'stale' | 'offline' | 'disconnected'
  age_ms: number | null; fix_age_ms: number | null
  gps_status: 'fix' | 'stale' | 'poor' | 'no_quality' | 'no_fix'
  packet: {
    device_id: string; seq: number
    gps: {satellites: number | null; hdop: number | null}
    imu: {valid: boolean; roll_deg: number; pitch_deg: number; accel_mps2: Vec; gyro_dps: Vec}
  } | null
  position: GpsPoint | null; route: GpsPoint[]; fence: (GpsPoint & {radius_m: number}) | null
  outside: boolean; high_activity: boolean; trace: Sample[]; events: Incident[]; scenario: string
  error: string | null
  vision: {
    status: 'uncalibrated' | 'lost' | 'outside_plane' | 'tracked'; age_ms: number | null
    calibration: {width_m: number; height_m: number; frame_width: number; frame_height: number} | null
    pixel: [number, number] | null; size_px: number | null; position: IndoorPoint | null; reference_samples?:number
    fence: (IndoorPoint & {radius_m: number}) | null; route: IndoorPoint[]; outside: boolean
  }
  inactivity: {field_seconds: number; motion_threshold: number; demo: boolean; demo_seconds: number; active: boolean}
}

export async function request<T = Station>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const binary = body instanceof Blob
  const response = await fetch(path, {
    method, signal,
    headers: body === undefined ? undefined : {'Content-Type': binary ? 'image/jpeg' : 'application/json'},
    body: binary ? body : body === undefined ? undefined : JSON.stringify(body),
  })
  if (response.ok) return response.json() as Promise<T>
  const message = await response.json().catch(() => ({}))
  throw new Error(typeof message.detail === 'string' ? message.detail : `Запрос отклонён (${response.status})`)
}

export const eventNames: Record<string, string> = {
  boundary: 'Выход за границу', return: 'Возврат в зону', activity: 'Резкое движение',
  inactivity: 'Длительная неподвижность', motion_recovered: 'Движение возобновилось',
  offline: 'Связь с тегом потеряна', recovered: 'Связь восстановлена',
}
export const sources: Record<string, string> = {
  wifi: 'Тег · Wi-Fi', serial: 'Тег · USB', simulation: 'Симуляция', camera: 'Камера · ArUco',
}
export const number = (value: number | null | undefined, digits = 1) => value == null ? '—' : value.toFixed(digits)
export const age = (ms: number | null | undefined) => ms == null ? '—' : `${number(ms / 1000)} с`
export const clock = (date: string) => new Date(date).toLocaleTimeString('ru-RU')

export const SOCKET_TIMEOUT_MS = 1800
export function activeAlert(state:Station|null, connected:boolean, indoor:boolean) {
  if(!state||!connected) return null
  if(indoor&&state.vision.status==='tracked'&&state.vision.outside) return {type:'boundary',source:'camera'}
  if(state.status==='offline') return {type:'offline',source:state.mode}
  if(!indoor&&state.gps_status==='fix'&&state.outside) return {type:'boundary',source:state.mode}
  if(state.status==='live'&&state.packet?.imu.valid) {
    if(state.high_activity) return {type:'activity',source:state.mode}
    if(state.inactivity.active) return {type:'inactivity',source:state.mode}
  }
  return null
}
export function effectiveStatus(state: Pick<Station, 'status'> | null, connected: boolean, receivedAgo: number): Station['status'] | 'backend_lost' {
  return connected && receivedAgo < SOCKET_TIMEOUT_MS ? state?.status ?? 'disconnected' : 'backend_lost'
}

export function orientationTarget(roll: number, pitch: number, fresh: boolean, offset: Point) {
  if (!fresh) return null
  const wrap = (degrees: number) => ((degrees + 180) % 360 + 360) % 360 - 180
  return {x: wrap(roll - offset.x), y: wrap(pitch - offset.y)}
}
