"""Quiz definitions (validated input) and runtime game state."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from enum import StrEnum

from pydantic import BaseModel, Field, model_validator


# ---------------------------------------------------------------------------
# Quiz definition (what the presenter submits)
# ---------------------------------------------------------------------------


class Question(BaseModel):
    text: str = Field(min_length=1, max_length=300)
    options: list[str] = Field(min_length=2, max_length=4)
    correct_index: int = Field(ge=0)
    time_limit: int = Field(default=20, ge=5, le=120, description="Seconds")

    @model_validator(mode="after")
    def _check(self) -> "Question":
        if any(not o.strip() for o in self.options):
            raise ValueError("Options cannot be empty")
        if self.correct_index >= len(self.options):
            raise ValueError("correct_index is out of range")
        return self


class Quiz(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    questions: list[Question] = Field(min_length=1, max_length=100)


# ---------------------------------------------------------------------------
# Runtime state
# ---------------------------------------------------------------------------


class Phase(StrEnum):
    LOBBY = "lobby"
    QUESTION = "question"
    REVEAL = "reveal"
    FINISHED = "finished"


@dataclass
class Answer:
    option: int
    elapsed: float
    correct: bool
    points: int


@dataclass
class Player:
    id: str
    name: str
    score: int = 0
    connected: bool = False
    # Id of the player's current WebSocket. With several backend instances a
    # player may reconnect to a different one, so only the latest connection
    # may mark the player as disconnected.
    conn_id: str | None = None


@dataclass
class Game:
    id: str
    presenter_token: str
    quiz: Quiz
    phase: Phase = Phase.LOBBY
    current_index: int = -1
    # Wall-clock time (time.time()), so every backend instance agrees on it.
    question_started_at: float | None = None
    players: dict[str, Player] = field(default_factory=dict)
    # answers for the *current* question, keyed by player id
    answers: dict[str, Answer] = field(default_factory=dict)
    created_at: float = field(default_factory=time.time)
    last_activity: float = field(default_factory=time.time)

    @property
    def current_question(self) -> Question | None:
        if 0 <= self.current_index < len(self.quiz.questions):
            return self.quiz.questions[self.current_index]
        return None

    def time_left(self) -> float:
        q = self.current_question
        if self.phase != Phase.QUESTION or q is None or self.question_started_at is None:
            return 0.0
        return max(0.0, q.time_limit - (time.time() - self.question_started_at))

    def leaderboard(self) -> list[Player]:
        return sorted(self.players.values(), key=lambda p: (-p.score, p.name.lower()))

    def rank_of(self, player_id: str) -> int | None:
        for i, p in enumerate(self.leaderboard(), start=1):
            if p.id == player_id:
                return i
        return None
