import { useEffect, useState } from 'react'

/** Counts down from `timeLeft` seconds, as reported by the server at local time `stamp` (ms). */
export function useCountdown(timeLeft: number, stamp: number, running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(id)
  }, [running])
  if (!running) return 0
  return Math.max(0, timeLeft - (now - stamp) / 1000)
}
