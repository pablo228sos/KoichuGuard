import {useEffect, useState} from 'react'
import {effectiveStatus, SOCKET_TIMEOUT_MS, type Station} from './station'

export function useStation() {
  const [state, setState] = useState<Station | null>(null)
  const [connected, setConnected] = useState(false)
  useEffect(() => {
    let socket: WebSocket | undefined
    let retry: number | undefined
    let watchdog: number | undefined
    let closed = false
    let retryDelay = 400

    function connect() {
      if (closed) return
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const wire = new WebSocket(`${protocol}//${location.host}/ws`)
      socket = wire
      function armWatchdog() {
        window.clearTimeout(watchdog)
        watchdog = window.setTimeout(() => {
          setConnected(false)
          wire.close()
        }, SOCKET_TIMEOUT_MS)
      }
      armWatchdog()
      wire.onmessage = ({data}) => {
        let snapshot: Station
        try { snapshot = JSON.parse(data) } catch { return }
        if (!snapshot?.session_id || !snapshot.vision) return
        retryDelay = 400
        armWatchdog()
        setState(snapshot)
        setConnected(true)
      }
      wire.onclose = () => {
        window.clearTimeout(watchdog)
        if (closed) return
        setConnected(false)
        retry = window.setTimeout(connect, retryDelay)
        retryDelay = Math.min(2400, retryDelay * 2)
      }
      wire.onerror = () => wire.close()
    }
    connect()
    return () => {
      closed = true
      window.clearTimeout(retry)
      window.clearTimeout(watchdog)
      socket?.close()
    }
  }, [])
  return {state, connected, status: effectiveStatus(state, connected, 0)}
}
