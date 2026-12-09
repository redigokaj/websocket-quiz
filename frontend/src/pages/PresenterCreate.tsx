import { useEffect, useState, type ButtonHTMLAttributes, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { createGame, presenterToken } from '../lib/api'
import type { QuestionInput, QuizInput } from '../lib/types'
import { OPTION_VARIANTS, optionLetter } from '../components/ui'

const DRAFT_KEY = 'quiz:draft'
const TIME_LIMITS = [10, 20, 30, 45, 60, 90, 120]

const newQuestion = (): QuestionInput => ({ text: '', options: ['', '', '', ''], correct_index: 0, time_limit: 20 })

const SAMPLE: QuizInput = {
  title: 'General knowledge',
  questions: [
    { text: 'What is the capital of Australia?', options: ['Sydney', 'Canberra', 'Melbourne', 'Perth'], correct_index: 1, time_limit: 20 },
    { text: 'Which planet is known as the Red Planet?', options: ['Venus', 'Jupiter', 'Mars', 'Mercury'], correct_index: 2, time_limit: 20 },
    { text: 'WebSockets upgrade from which protocol?', options: ['HTTP', 'FTP'], correct_index: 0, time_limit: 10 },
  ],
}

function loadDraft(): QuizInput {
  try {
    return (JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null') as QuizInput | null) ?? SAMPLE
  } catch {
    return SAMPLE
  }
}

export default function PresenterCreate() {
  const navigate = useNavigate()
  const [quiz, setQuiz] = useState(loadDraft)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(quiz))
  }, [quiz])

  const updateQ = (qi: number, patch: Partial<QuestionInput>) =>
    setQuiz((z) => ({ ...z, questions: z.questions.map((q, i) => (i === qi ? { ...q, ...patch } : q)) }))
  const removeQ = (qi: number) => setQuiz((z) => ({ ...z, questions: z.questions.filter((_, i) => i !== qi) }))
  const moveQ = (qi: number, dir: -1 | 1) =>
    setQuiz((z) => {
      const j = qi + dir
      if (j < 0 || j >= z.questions.length) return z
      const qs = [...z.questions]
      const [moved] = qs.splice(qi, 1)
      if (moved) qs.splice(j, 0, moved)
      return { ...z, questions: qs }
    })

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(null)
    // Drop empty trailing options (2–4 allowed) and keep correct_index pointing at the same option.
    const questions = quiz.questions.map((q): QuestionInput => {
      const kept = q.options.map((text, i) => ({ text: text.trim(), i })).filter((o) => o.text)
      return {
        text: q.text.trim(),
        options: kept.map((o) => o.text),
        correct_index: kept.findIndex((o) => o.i === q.correct_index),
        time_limit: q.time_limit,
      }
    })
    const bad = questions.findIndex((q) => !q.text || q.options.length < 2 || q.correct_index < 0)
    if (bad >= 0) {
      setError(`Question ${bad + 1} needs text, at least 2 options and a correct answer that is filled in.`)
      return
    }
    setBusy(true)
    try {
      const { game_id, presenter_token } = await createGame({ title: quiz.title.trim(), questions })
      presenterToken.set(game_id, presenter_token)
      navigate(`/presenter/${game_id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="mx-auto max-w-3xl p-4 pb-32 sm:p-8">
      <header className="mb-8 flex items-center justify-between">
        <Link to="/" className="text-slate-400 hover:text-white">← Live Quiz</Link>
        <button
          type="button"
          onClick={() => confirm('Replace the current draft with a fresh one?') && setQuiz({ title: '', questions: [newQuestion()] })}
          className="text-sm text-slate-400 hover:text-white"
        >
          Clear draft
        </button>
      </header>

      <form onSubmit={submit} className="flex flex-col gap-6">
        <input
          value={quiz.title}
          onChange={(e) => setQuiz({ ...quiz, title: e.target.value })}
          placeholder="Quiz title"
          required
          maxLength={120}
          className="w-full border-b-2 border-slate-700 bg-transparent pb-2 text-4xl font-black outline-none focus:border-indigo-500"
        />

        {quiz.questions.map((q, qi) => (
          <section key={qi} className="rounded-2xl bg-slate-900 p-5 ring-1 ring-slate-800">
            <div className="mb-3 flex items-center gap-2">
              <span className="font-bold text-indigo-400">Question {qi + 1}</span>
              <div className="ml-auto flex items-center gap-1 text-slate-400">
                <select
                  value={q.time_limit}
                  onChange={(e) => updateQ(qi, { time_limit: Number(e.target.value) })}
                  className="rounded-lg bg-slate-800 px-2 py-1 text-sm"
                  title="Time limit"
                >
                  {TIME_LIMITS.map((t) => <option key={t} value={t}>{t}s</option>)}
                </select>
                <IconBtn onClick={() => moveQ(qi, -1)} disabled={qi === 0} title="Move up">↑</IconBtn>
                <IconBtn onClick={() => moveQ(qi, 1)} disabled={qi === quiz.questions.length - 1} title="Move down">↓</IconBtn>
                <IconBtn onClick={() => removeQ(qi)} disabled={quiz.questions.length === 1} title="Delete">✕</IconBtn>
              </div>
            </div>
            <input
              value={q.text}
              onChange={(e) => updateQ(qi, { text: e.target.value })}
              placeholder="Type your question"
              maxLength={300}
              className="mb-4 w-full rounded-lg bg-slate-800 px-4 py-3 text-lg outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <div className="grid gap-3 sm:grid-cols-2">
              {[0, 1, 2, 3].map((oi) => (
                <label key={oi} className={`flex items-center gap-2 rounded-lg p-2 font-bold ${OPTION_VARIANTS[q.correct_index === oi ? 'correct' : 'default']}`}>
                  <span className="w-6 text-center">{optionLetter(oi)}.</span>
                  <input
                    value={q.options[oi] ?? ''}
                    onChange={(e) => {
                      const options = [...q.options]
                      options[oi] = e.target.value
                      updateQ(qi, { options })
                    }}
                    placeholder={oi < 2 ? `Option ${optionLetter(oi)}` : `Option ${optionLetter(oi)} (optional)`}
                    maxLength={100}
                    className="min-w-0 flex-1 rounded bg-white/60 px-2 py-1.5 font-semibold text-slate-900 placeholder:text-slate-500 outline-none"
                  />
                  <input
                    type="radio"
                    name={`correct-${qi}`}
                    checked={q.correct_index === oi}
                    onChange={() => updateQ(qi, { correct_index: oi })}
                    className="size-5 accent-emerald-700"
                    title="Correct answer"
                  />
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs text-slate-500">Select the radio button of the correct answer (shown in green).</p>
          </section>
        ))}

        <button
          type="button"
          onClick={() => setQuiz({ ...quiz, questions: [...quiz.questions, newQuestion()] })}
          className="rounded-2xl border-2 border-dashed border-slate-700 py-4 font-bold text-slate-400 hover:border-indigo-500 hover:text-white"
        >
          + Add question
        </button>

        <div className="fixed inset-x-0 bottom-0 border-t border-slate-800 bg-slate-950/90 p-4 backdrop-blur">
          <div className="mx-auto flex max-w-3xl items-center gap-4">
            <p className="flex-1 whitespace-pre-line text-sm text-rose-400">{error}</p>
            <span className="text-sm text-slate-400">{quiz.questions.length} questions</span>
            <button
              disabled={busy}
              className="rounded-xl bg-indigo-600 px-6 py-3 font-bold hover:bg-indigo-500 disabled:opacity-50"
            >
              {busy ? 'Creating…' : 'Create game →'}
            </button>
          </div>
        </div>
      </form>
    </main>
  )
}

function IconBtn({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...props} className="size-8 rounded-lg hover:bg-slate-800 hover:text-white disabled:opacity-30">
      {children}
    </button>
  )
}
