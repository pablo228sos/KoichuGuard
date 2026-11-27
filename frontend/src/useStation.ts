import {useEffect, useState} from 'react'
import {effectiveStatus, request, SOCKET_TIMEOUT_MS, type Station} from './station'

export function useStation() {
  const [state, setState] = useState<Station | null>(null)
  const [connected, setConnected] = useState(false)
  useEffect(() => {
    if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
      let disposed = false
      let timer: number | undefined
      let active: AbortController | undefined

      async function poll() {
        active = new AbortController()
        const timeout = window.setTimeout(() => active?.abort(), SOCKET_TIMEOUT_MS)
        try {
          const snapshot = await request<Station>('/api/state', 'GET', undefined, active.signal)
          if (!disposed) {
            setState(snapshot)
            setConnected(true)
          }
        } catch {
          if (!disposed) setConnected(false)
        } finally {
          window.clearTimeout(timeout)
          if (!disposed) timer = window.setTimeout(poll, 375)
        }
      }

      void poll()
      return () => {
        disposed = true
        window.clearTimeout(timer)
        active?.abort()
      }
    }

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
