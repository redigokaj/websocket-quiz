// Shapes of the messages exchanged with the backend (see backend/app/engine.py).

export type Phase = 'lobby' | 'question' | 'reveal' | 'finished'

export interface QuestionView {
  text: string
  options: string[]
  time_limit: number
}

// `question` and `correct_index` depend on the phase, so states are discriminated unions on `phase`.
type LobbyPhase = { phase: 'lobby'; question: null; correct_index: null }
type QuestionPhase = { phase: 'question'; question: QuestionView; correct_index: null }
type RevealPhase = { phase: 'reveal'; question: QuestionView; correct_index: number }
type FinishedPhase = { phase: 'finished'; question: null; correct_index: null }

interface CommonState {
  type: 'state'
  game_id: string
  title: string
  question_index: number
  total_questions: number
  time_left: number
  player_count: number
}

export interface PresenterPlayer {
  id: string
  name: string
  score: number
  connected: boolean
  last_points: number
}

interface PresenterCommon extends CommonState {
  role: 'presenter'
  answered_count: number
  players: PresenterPlayer[]
}

export type PresenterState = PresenterCommon &
  (
    | (LobbyPhase & { distribution: null })
    | (QuestionPhase & { distribution: null })
    | (RevealPhase & { distribution: number[] })
    | (FinishedPhase & { distribution: null })
  )

export interface You {
  id: string
  name: string
  score: number
  rank: number | null
  answer: number | null
  correct: boolean | null
  points: number | null
}

export interface PodiumEntry {
  name: string
  score: number
}

interface PlayerCommon extends CommonState {
  role: 'player'
  you: You | null
}

export type PlayerState = PlayerCommon &
  (
    | (LobbyPhase & { podium: null })
    | (QuestionPhase & { podium: null })
    | (RevealPhase & { podium: null })
    | (FinishedPhase & { podium: PodiumEntry[] })
  )

/** A state snapshot plus the local time it arrived, used to run the countdown. */
export type Received<T> = T & { receivedAt: number }

/** Narrows a state union to one phase. */
export type InPhase<S extends { phase: Phase }, P extends Phase> = Extract<S, { phase: P }>

export interface ErrorMessage {
  type: 'error'
  message: string
}

export type PresenterServerMessage = PresenterState | ErrorMessage
export type PlayerServerMessage =
  | PlayerState
  | ErrorMessage
  | { type: 'joined'; player_id: string; name: string }
  | { type: 'kicked' }

export type PresenterClientMessage =
  | { type: 'start' }
  | { type: 'next' }
  | { type: 'end' }
  | { type: 'kick'; player_id: string }

export type PlayerClientMessage =
  | { type: 'join'; name: string }
  | { type: 'join'; player_id: string }
  | { type: 'answer'; option: number }

// REST

export interface QuestionInput {
  text: string
  options: string[]
  correct_index: number
  time_limit: number
}

export interface QuizInput {
  title: string
  questions: QuestionInput[]
}

export interface CreateGameResponse {
  game_id: string
  presenter_token: string
}
