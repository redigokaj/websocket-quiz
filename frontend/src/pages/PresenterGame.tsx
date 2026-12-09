import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { QRCodeSVG } from 'qrcode.react'
import { presenterToken, wsUrl } from '../lib/api'
import { useGameSocket } from '../lib/useGameSocket'
import type {
  InPhase, PresenterClientMessage, PresenterServerMessage, PresenterState, Received,
} from '../lib/types'
import {
  ConnectionBadge, Countdown, FullScreenMessage, Leaderboard, OptionTile, Podium, Toast, optionLetter,
} from '../components/ui'

type State = Received<PresenterState>
type Send = (msg: PresenterClientMessage) => void
interface ScreenProps<P extends PresenterState['phase']> {
  state: InPhase<State, P>
  send: Send
}

export default function PresenterGame() {
  const { gameId = '' } = useParams()
  const id = gameId.toUpperCase()
  const token = presenterToken.get(id)
  const [state, setState] = useState<State | null>(null)
  const [error, setError] = useState<string | null>(null)

  const { status, fatal, send } = useGameSocket<PresenterServerMessage, PresenterClientMessage>(
    token ? wsUrl(`/ws/presenter/${id}?token=${encodeURIComponent(token)}`) : null,
    {
      onMessage: (msg) => {
        if (msg.type === 'state') setState({ ...msg, receivedAt: Date.now() })
        else if (msg.type === 'error') setError(msg.message)
      },
    },
  )

  if (!token) {
    return (
      <FullScreenMessage title="Not the presenter">
        <p className="text-slate-400">This browser didn't create game {id}.</p>
        <Link to="/presenter" className="text-indigo-400 underline">Create a new quiz</Link>
      </FullScreenMessage>
    )
  }
  if (fatal) {
    return (
      <FullScreenMessage title={fatal}>
        <Link to="/presenter" className="text-indigo-400 underline">Create a new quiz</Link>
      </FullScreenMessage>
    )
  }
  if (!state) return <FullScreenMessage title="Connecting…" />

  let screen: ReactNode
  switch (state.phase) {
    case 'lobby':
      screen = <Lobby state={state} send={send} />
      break
    case 'question':
      screen = <QuestionScreen state={state} send={send} />
      break
    case 'reveal':
      screen = <RevealScreen state={state} send={send} />
      break
    case 'finished':
      screen = <FinishedScreen state={state} />
      break
  }

  return (
    <>
      <Toast message={error} onClose={() => setError(null)} />
      <ConnectionBadge status={status} />
      {screen}
    </>
  )
}

function TopBar({ state, children }: { state: State; children?: ReactNode }) {
  return (
    <header className="flex items-center gap-4 border-b border-slate-800 px-6 py-3">
      <span className="font-black">{state.title}</span>
      {state.question_index >= 0 && state.phase !== 'finished' && (
        <span className="text-slate-400">Question {state.question_index + 1} / {state.total_questions}</span>
      )}
      <span className="ml-auto font-mono text-slate-400">#{state.game_id}</span>
      {children}
    </header>
  )
}

function PrimaryButton({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className="rounded-xl bg-indigo-600 px-8 py-4 text-xl font-bold shadow-lg hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
    >
      {children}
    </button>
  )
}

function Lobby({ state, send }: ScreenProps<'lobby'>) {
  const joinUrl = `${window.location.origin}/player/${state.game_id}`
  return (
    <main className="flex min-h-screen flex-col">
      <TopBar state={state} />
      <div className="grid flex-1 gap-8 p-6 lg:grid-cols-[auto_1fr] lg:p-10">
        <section className="flex flex-col items-center gap-6 rounded-3xl bg-slate-900 p-8 ring-1 ring-slate-800">
          <p className="text-lg text-slate-400">Join at <span className="font-semibold text-white">{window.location.host}/player</span> with code</p>
          <p className="font-mono text-7xl font-black tracking-[0.2em] text-indigo-400">{state.game_id}</p>
          <div className="rounded-2xl bg-white p-4">
            <QRCodeSVG value={joinUrl} size={240} marginSize={0} />
          </div>
          <a href={joinUrl} target="_blank" rel="noreferrer" className="break-all text-sm text-slate-500 hover:text-slate-300">
            {joinUrl}
          </a>
        </section>

        <section className="flex flex-col gap-6">
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-3xl font-black">
              {state.player_count} {state.player_count === 1 ? 'player' : 'players'}
            </h2>
            <PrimaryButton onClick={() => send({ type: 'start' })} disabled={state.player_count === 0}>
              Start game →
            </PrimaryButton>
          </div>
          {state.players.length === 0 ? (
            <p className="animate-pulse text-xl text-slate-500">Waiting for players to join…</p>
          ) : (
            <ul className="flex flex-wrap gap-3">
              {state.players.map((p) => (
                <li key={p.id} className="animate-pop">
                  <button
                    onClick={() => confirm(`Remove ${p.name}?`) && send({ type: 'kick', player_id: p.id })}
                    title="Click to remove"
                    className={`rounded-xl px-5 py-3 text-xl font-bold hover:line-through ${p.connected ? 'bg-slate-800' : 'bg-slate-900 text-slate-500'}`}
                  >
                    {p.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  )
}

function QuestionScreen({ state, send }: ScreenProps<'question'>) {
  const q = state.question
  return (
    <main className="flex min-h-screen flex-col">
      <TopBar state={state} />
      <div className="flex flex-1 flex-col gap-8 p-6 lg:p-10">
        <h1 className="text-center text-4xl font-black leading-tight lg:text-5xl">{q.text}</h1>
        <Countdown key={state.question_index} state={state} total={q.time_limit} />
        <div className="flex items-center justify-between">
          <div className="text-center">
            <div className="text-5xl font-black tabular-nums">{state.answered_count}</div>
            <div className="text-slate-400">of {state.player_count} answered</div>
          </div>
          <PrimaryButton onClick={() => send({ type: 'next' })}>Reveal answer</PrimaryButton>
        </div>
        <div className="mt-auto grid gap-4 md:grid-cols-2">
          {q.options.map((text, i) => <OptionTile key={i} index={i} text={text} />)}
        </div>
      </div>
    </main>
  )
}

function RevealScreen({ state, send }: ScreenProps<'reveal'>) {
  const q = state.question
  const max = Math.max(1, ...state.distribution)
  const last = state.question_index + 1 >= state.total_questions
  return (
    <main className="flex min-h-screen flex-col">
      <TopBar state={state} />
      <div className="grid flex-1 gap-8 p-6 lg:grid-cols-[3fr_2fr] lg:p-10">
        <section className="flex flex-col gap-6">
          <h1 className="text-3xl font-black">{q.text}</h1>
          <div className="flex h-48 items-end gap-4">
            {q.options.map((_, i) => {
              const count = state.distribution[i] ?? 0
              return (
                <div key={i} className="flex flex-1 flex-col items-center justify-end gap-2 h-full">
                  <span className="text-2xl font-black">{count}</span>
                  <div
                    className={`w-full rounded-t-lg transition-all duration-700 ${i === state.correct_index ? 'bg-emerald-600' : 'bg-rose-600 opacity-60'}`}
                    style={{ height: `${(count / max) * 100}%`, minHeight: 6 }}
                  />
                  <span className="font-bold text-slate-400">{optionLetter(i)}</span>
                </div>
              )
            })}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {q.options.map((text, i) => (
              <OptionTile key={i} index={i} text={text} size="sm" variant={i === state.correct_index ? 'correct' : 'wrong'} dimmed={i !== state.correct_index}>
                {i === state.correct_index && <span className="text-2xl">✓</span>}
              </OptionTile>
            ))}
          </div>
        </section>
        <section className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <h2 className="text-2xl font-black">Leaderboard</h2>
            <PrimaryButton onClick={() => send({ type: 'next' })}>{last ? 'Final results' : 'Next question →'}</PrimaryButton>
          </div>
          <Leaderboard players={state.players} limit={8} />
        </section>
      </div>
    </main>
  )
}

function FinishedScreen({ state }: Pick<ScreenProps<'finished'>, 'state'>) {
  return (
    <main className="flex min-h-screen flex-col">
      <TopBar state={state}>
        <Link to="/presenter" className="rounded-lg bg-slate-800 px-4 py-2 font-semibold hover:bg-slate-700">New quiz</Link>
      </TopBar>
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-10 p-6 lg:p-10">
        <h1 className="text-center text-5xl font-black">🏆 Final results</h1>
        <Podium players={state.players} />
        <Leaderboard players={state.players.map((p) => ({ ...p, last_points: 0 }))} />
      </div>
    </main>
  )
}
