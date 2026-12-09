import type { ReactNode } from 'react'
import { useCountdown } from '../lib/useCountdown'
import type { SocketStatus } from '../lib/useGameSocket'
import type { Phase, PodiumEntry } from '../lib/types'

export const optionLetter = (index: number): string => String.fromCharCode(65 + index) // 0 -> "A"

// default: light blue, selected: dark blue, correct: green, wrong: red
export const OPTION_VARIANTS = {
  default: 'bg-sky-200 text-slate-900',
  selected: 'bg-blue-800 text-white',
  correct: 'bg-emerald-600 text-white',
  wrong: 'bg-rose-600 text-white',
} as const

export type OptionVariant = keyof typeof OPTION_VARIANTS

interface OptionTileProps {
  index: number
  text: string
  variant?: OptionVariant
  dimmed?: boolean
  onClick?: () => void
  disabled?: boolean
  size?: 'sm' | 'lg'
  children?: ReactNode
}

export function OptionTile({ index, text, variant = 'default', dimmed, onClick, disabled, size = 'lg', children }: OptionTileProps) {
  const className = [
    OPTION_VARIANTS[variant],
    'relative flex items-center gap-3 rounded-2xl p-4 text-left font-bold shadow-lg transition',
    size === 'lg' ? 'text-2xl min-h-24' : 'text-lg min-h-16',
    onClick && !disabled ? 'hover:bg-sky-300 active:scale-[0.98] cursor-pointer' : '',
    dimmed ? 'opacity-40' : '',
  ].join(' ')
  const content = (
    <>
      <span className="shrink-0">{optionLetter(index)}.</span>
      <span className="flex-1 break-words">{text}</span>
      {children}
    </>
  )
  return onClick ? (
    <button type="button" onClick={onClick} disabled={disabled} className={className}>
      {content}
    </button>
  ) : (
    <div className={className}>{content}</div>
  )
}

interface CountdownProps {
  state: { time_left: number; receivedAt: number; phase: Phase }
  total: number
}

export function Countdown({ state, total }: CountdownProps) {
  const left = useCountdown(state.time_left, state.receivedAt, state.phase === 'question')
  const pct = total ? (left / total) * 100 : 0
  return (
    <div className="flex items-center gap-3">
      <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-800">
        <div
          className={`h-full transition-[width] duration-100 ${left <= 5 ? 'bg-rose-500' : 'bg-indigo-500'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="w-12 text-right text-2xl font-black tabular-nums">{Math.ceil(left)}</span>
    </div>
  )
}

interface LeaderboardEntry {
  id: string
  name: string
  score: number
  last_points?: number
}

export function Leaderboard({ players, limit, highlightId }: { players: LeaderboardEntry[]; limit?: number; highlightId?: string }) {
  const list = limit ? players.slice(0, limit) : players
  return (
    <ol className="flex flex-col gap-2">
      {list.map((p, i) => (
        <li
          key={p.id}
          className={`flex items-center gap-4 rounded-xl px-4 py-3 ${p.id === highlightId ? 'bg-indigo-600' : 'bg-slate-800'}`}
        >
          <span className="w-8 text-xl font-black text-slate-400">{i + 1}</span>
          <span className="flex-1 truncate text-lg font-semibold">{p.name}</span>
          {!!p.last_points && <span className="text-sm font-bold text-emerald-400">+{p.last_points}</span>}
          <span className="text-xl font-black tabular-nums">{p.score}</span>
        </li>
      ))}
    </ol>
  )
}

export function Podium({ players }: { players: PodiumEntry[] }) {
  const order = [1, 0, 2] // 2nd, 1st, 3rd
  const heights = ['h-40', 'h-28', 'h-20']
  const medals = ['🥇', '🥈', '🥉']
  return (
    <div className="flex items-end justify-center gap-4">
      {order.map((i) => {
        const p = players[i]
        return p ? (
          <div key={i} className="flex w-32 flex-col items-center gap-2 animate-pop sm:w-40">
            <span className="text-4xl">{medals[i]}</span>
            <span className="w-full truncate text-center text-lg font-bold">{p.name}</span>
            <span className="text-slate-400 tabular-nums">{p.score}</span>
            <div className={`${heights[i]} w-full rounded-t-xl bg-gradient-to-t from-indigo-800 to-indigo-500`} />
          </div>
        ) : null
      })}
    </div>
  )
}

export function ConnectionBadge({ status }: { status: SocketStatus }) {
  if (status === 'open') return null
  return (
    <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-full bg-amber-500 px-4 py-2 text-sm font-bold text-slate-950 shadow-lg">
      {status === 'connecting' ? 'Connecting…' : 'Connection lost – reconnecting…'}
    </div>
  )
}

export function Toast({ message, onClose }: { message: string | null; onClose: () => void }) {
  if (!message) return null
  return (
    <button
      onClick={onClose}
      className="fixed top-4 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-rose-600 px-5 py-3 font-semibold shadow-lg animate-pop"
    >
      {message}
    </button>
  )
}

export function FullScreenMessage({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="text-3xl font-black">{title}</h1>
      {children}
    </main>
  )
}
