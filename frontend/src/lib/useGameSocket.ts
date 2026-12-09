import { useCallback, useEffect, useRef, useState } from 'react'

export type SocketStatus = 'connecting' | 'open' | 'closed' | 'fatal'

// Close codes sent by the backend that mean "don't bother reconnecting".
const FATAL_CODES: Record<number, string> = {
  4001: 'You were removed from the game.',
  4002: 'This game was opened in another tab.', // replaced by a newer connection of the same player
  4403: 'You are not allowed to present this game.',
  4404: 'Game not found.',
}

interface Handlers<In, Out> {
  /** Runs on every (re)connect. */
  onOpen?: (send: (msg: Out) => void) => void
  onMessage?: (msg: In) => void
}

/**
 * Opens a WebSocket and keeps it alive with exponential back-off.
 * `In` is the type of messages received, `Out` the type of messages sent.
 * Pass `null` as the URL to stay disconnected.
 */
export function useGameSocket<In, Out>(url: string | null, { onOpen, onMessage }: Handlers<In, Out>) {
  const [status, setStatus] = useState<SocketStatus>('connecting')
  const [fatal, setFatal] = useState<string | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const handlers = useRef<Handlers<In, Out>>({ onOpen, onMessage })
  handlers.current = { onOpen, onMessage }

  const send = useCallback((msg: Out) => {
    const ws = wsRef.current
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
  }, [])

  useEffect(() => {
    if (!url) return
    let attempt = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false

    const connect = () => {
      setStatus('connecting')
      const ws = new WebSocket(url)
      wsRef.current = ws
      ws.onopen = () => {
        attempt = 0
        setStatus('open')
        handlers.current.onOpen?.(send)
      }
      ws.onmessage = (e: MessageEvent<string>) => {
        try {
          handlers.current.onMessage?.(JSON.parse(e.data) as In)
        } catch (err) {
          console.error('Bad message', err)
        }
      }
      ws.onclose = (e) => {
        if (stopped) return
        const reason = FATAL_CODES[e.code]
        if (reason) {
          setFatal(reason)
          setStatus('fatal')
          return
        }
        setStatus('closed')
        const delay = Math.min(10000, 500 * 2 ** attempt++)
        timer = setTimeout(connect, delay)
      }
    }
    connect()

    return () => {
      stopped = true
      clearTimeout(timer)
      wsRef.current?.close()
    }
  }, [url, send])

  return { status, fatal, send }
}
