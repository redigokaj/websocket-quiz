import type { CreateGameResponse, QuizInput } from './types'

export const API_URL = import.meta.env.VITE_API_URL ?? ''

/** WebSocket URL for a path, derived from VITE_API_URL or the current origin. */
export function wsUrl(path: string): string {
  const base = API_URL || window.location.origin
  return base.replace(/^http/, 'ws') + path
}

interface ValidationIssue {
  loc: (string | number)[]
  msg: string
}

export async function createGame(quiz: QuizInput): Promise<CreateGameResponse> {
  const res = await fetch(`${API_URL}/api/games`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(quiz),
  })
  if (!res.ok) {
    const body: { detail?: string | ValidationIssue[] } = await res.json().catch(() => ({}))
    const detail = Array.isArray(body.detail)
      ? body.detail.map((d) => `${d.loc.slice(1).join('.')}: ${d.msg}`).join('\n')
      : body.detail
    throw new Error(detail || `Request failed (${res.status})`)
  }
  return res.json() as Promise<CreateGameResponse>
}

// Presenter tokens survive restarts of the browser (localStorage).
export const presenterToken = {
  get: (id: string) => localStorage.getItem(`quiz:presenter:${id}`),
  set: (id: string, token: string) => localStorage.setItem(`quiz:presenter:${id}`, token),
}

// Player ids are per tab (sessionStorage): a refresh resumes the same player,
// while several tabs of the same browser can act as different players.
export const playerSession = {
  get: (id: string) => sessionStorage.getItem(`quiz:player:${id}`),
  set: (id: string, pid: string) => sessionStorage.setItem(`quiz:player:${id}`, pid),
  clear: (id: string) => sessionStorage.removeItem(`quiz:player:${id}`),
}
