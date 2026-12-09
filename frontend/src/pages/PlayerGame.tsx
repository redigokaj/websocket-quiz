import { useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { playerSession, wsUrl } from '../lib/api'
import { useGameSocket } from '../lib/useGameSocket'
import type { PlayerClientMessage, PlayerServerMessage, PlayerState, Received, You } from '../lib/types'
import { ConnectionBadge, Countdown, FullScreenMessage, OptionTile, Podium, Toast, type OptionVariant } from '../components/ui'

export default function PlayerGame() {
  const { gameId = '' } = useParams()
  const id = gameId.toUpperCase()
  const [state, setState] = useState<Received<PlayerState> | null>(null)
  const [joined, setJoined] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<number | null>(null) // option clicked, awaiting server confirmation
  const [resuming, setResuming] = useState(false) // re-joining with a stored player id

  const { status, fatal, send } = useGameSocket<PlayerServerMessage, PlayerClientMessage>(wsUrl(`/ws/player/${id}`), {
    // On every (re)connect, resume our existing player if we have one.
    onOpen: (send) => {
      setJoined(false)
      const pid = playerSession.get(id)
      setResuming(Boolean(pid))
      if (pid) send({ type: 'join', player_id: pid })
    },
    onMessage: (msg) => {
      if (msg.type === 'joined') {
        playerSession.set(id, msg.player_id)
        setResuming(false)
        setJoined(true)
      } else if (msg.type === 'state') {
        setState({ ...msg, receivedAt: Date.now() })
        setPending(null)
      } else if (msg.type === 'kicked') {
        playerSession.clear(id)
      } else if (msg.type === 'error') {
        if (resuming) {
          // Our stored player no longer exists: forget it and ask for a name.
          playerSession.clear(id)
          setResuming(false)
        } else {
          setError(msg.message)
          setPending(null)
        }
      }
    },
  })

  if (fatal) {
    return (
      <FullScreenMessage title={fatal}>
        <Link to="/player" className="text-indigo-400 underline">Join another game</Link>
      </FullScreenMessage>
    )
  }

  let content: ReactNode
  if (!joined) {
    content = resuming || status !== 'open'
      ? <FullScreenMessage title="Connecting…" />
      : <NameForm gameId={id} onJoin={(name) => send({ type: 'join', name })} />
  } else if (!state?.you) {
    content = <FullScreenMessage title="Loading…" />
  } else {
    const answer = (option: number) => {
      setPending(option)
      send({ type: 'answer', option })
    }
    content = <PlayerScreen state={state} you={state.you} pending={pending} onAnswer={answer} />
  }

  return (
    <>
      <Toast message={error} onClose={() => setError(null)} />
      <ConnectionBadge status={status} />
      {content}
    </>
  )
}

function NameForm({ gameId, onJoin }: { gameId: string; onJoin: (name: string) => void }) {
  const [name, setName] = useState('')
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 p-6">
      <p className="text-slate-400">Game <span className="font-mono font-bold text-white">#{gameId}</span></p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) onJoin(name.trim())
        }}
        className="flex w-full max-w-sm flex-col gap-4"
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Your nickname"
          maxLength={24}
          autoFocus
          className="rounded-xl bg-white px-4 py-4 text-center text-2xl font-bold text-slate-900 outline-none placeholder:text-slate-400"
        />
        <button disabled={!name.trim()} className="rounded-xl bg-indigo-600 py-4 text-xl font-bold hover:bg-indigo-500 disabled:opacity-40">
          Join
        </button>
      </form>
    </main>
  )
}

interface PlayerScreenProps {
  state: Received<PlayerState>
  you: You
  pending: number | null
  onAnswer: (option: number) => void
}

function PlayerScreen({ state, you, pending, onAnswer }: PlayerScreenProps) {
  return (
    <div className="flex min-h-[100dvh] flex-col">
      <header className="flex items-center gap-3 bg-slate-900 px-4 py-3">
        <span className="truncate font-bold">{you.name}</span>
        {state.question_index >= 0 && state.phase !== 'finished' && (
          <span className="text-sm text-slate-400">{state.question_index + 1}/{state.total_questions}</span>
        )}
        <span className="ml-auto rounded-lg bg-slate-800 px-3 py-1 font-black tabular-nums">{you.score}</span>
      </header>
      <main className="flex flex-1 flex-col p-4">
        {state.phase === 'lobby' && (
          <Centered>
            <p className="text-3xl font-black">You're in!</p>
            <p className="text-slate-400">See your name on screen? Waiting for the host to start…</p>
            <p className="animate-pulse text-sm text-slate-500">{state.player_count} players joined</p>
          </Centered>
        )}

        {state.phase === 'question' && (
          you.answer == null && pending == null ? (
            <div className="flex flex-1 flex-col gap-4">
              <p className="text-center text-xl font-bold">{state.question.text}</p>
              <Countdown key={state.question_index} state={state} total={state.question.time_limit} />
              <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-2">
                {state.question.options.map((text, i) => (
                  <OptionTile key={i} index={i} text={text} onClick={() => onAnswer(i)} />
                ))}
              </div>
            </div>
          ) : (
            <Centered>
              <div className="flex w-full max-w-md flex-col gap-2">
                {state.question.options.map((text, i) => {
                  const picked = i === (you.answer ?? pending)
                  return <OptionTile key={i} index={i} text={text} size="sm" variant={picked ? 'selected' : 'default'} dimmed={!picked} />
                })}
              </div>
              <p className="text-2xl font-black">Answer locked in</p>
              <p className="animate-pulse text-slate-400">Waiting for the others…</p>
            </Centered>
          )
        )}

        {state.phase === 'reveal' && (
          <Centered>
            {you.answer == null ? (
              <>
                <span className="text-7xl">⏰</span>
                <p className="text-3xl font-black">Time's up</p>
              </>
            ) : you.correct ? (
              <>
                <span className="text-7xl animate-pop">✅</span>
                <p className="text-3xl font-black text-emerald-400">Correct!</p>
                <p className="text-xl font-bold">+{you.points}</p>
              </>
            ) : (
              <>
                <span className="text-7xl animate-pop">❌</span>
                <p className="text-3xl font-black text-rose-400">Wrong</p>
              </>
            )}
            <div className="flex w-full max-w-md flex-col gap-2">
              {state.question.options.map((text, i) => {
                const variant: OptionVariant = i === state.correct_index ? 'correct' : i === you.answer ? 'wrong' : 'default'
                return <OptionTile key={i} index={i} text={text} size="sm" variant={variant} dimmed={variant === 'default'} />
              })}
            </div>
            <p className="text-slate-300">You're <b>#{you.rank}</b> of {state.player_count}</p>
          </Centered>
        )}

        {state.phase === 'finished' && (
          <Centered>
            <p className="text-slate-400">Game over</p>
            <p className="text-5xl font-black">#{you.rank}</p>
            <p className="mb-6 text-xl">{you.score} points</p>
            <Podium players={state.podium} />
            <Link to="/player" className="mt-6 text-indigo-400 underline">Join another game</Link>
          </Centered>
        )}
      </main>
    </div>
  )
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">{children}</div>
}
