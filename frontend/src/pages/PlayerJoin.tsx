import { useState } from 'react'
import { Link, useNavigate } from 'react-router'

export default function PlayerJoin() {
  const navigate = useNavigate()
  const [code, setCode] = useState('')

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-8 p-6">
      <Link to="/" className="text-4xl font-black">Live Quiz</Link>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (code.trim()) navigate(`/player/${code.trim().toUpperCase()}`)
        }}
        className="flex w-full max-w-sm flex-col gap-4"
      >
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/[^a-z0-9]/gi, '').toUpperCase())}
          placeholder="GAME CODE"
          maxLength={6}
          autoFocus
          autoCapitalize="characters"
          autoComplete="off"
          className="rounded-xl bg-white px-4 py-4 text-center font-mono text-3xl font-black tracking-[0.3em] text-slate-900 outline-none placeholder:text-slate-400"
        />
        <button disabled={code.length < 6} className="rounded-xl bg-indigo-600 py-4 text-xl font-bold hover:bg-indigo-500 disabled:opacity-40">
          Enter
        </button>
      </form>
    </main>
  )
}
