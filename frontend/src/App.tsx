import { Link, Navigate, Route, Routes } from 'react-router'
import PresenterCreate from './pages/PresenterCreate'
import PresenterGame from './pages/PresenterGame'
import PlayerJoin from './pages/PlayerJoin'
import PlayerGame from './pages/PlayerGame'

function Home() {
  return (
    <main className="min-h-screen flex flex-col items-center justify-center gap-8 p-6">
      <h1 className="text-5xl font-black tracking-tight">Live Quiz</h1>
      <div className="flex flex-col sm:flex-row gap-4">
        <Link to="/presenter" className="px-8 py-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-lg font-bold">
          Host a quiz
        </Link>
        <Link to="/player" className="px-8 py-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-lg font-bold">
          Join a game
        </Link>
      </div>
    </main>
  )
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/presenter" element={<PresenterCreate />} />
      <Route path="/presenter/:gameId" element={<PresenterGame />} />
      <Route path="/player" element={<PlayerJoin />} />
      <Route path="/player/:gameId" element={<PlayerGame />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
