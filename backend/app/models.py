from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field

TaskStatus = Literal["not_started", "studying", "studied", "mastered"]
BlockStatus = Literal["planned", "in_progress", "completed", "partial", "missed", "skipped"]
BlockType = Literal["study", "revision", "final_revision", "exam_rest", "light_preview"]
TimerMode = Literal["pomodoro", "stopwatch"]
TimerPhase = Literal["study", "break"]


class SubjectUpdate(BaseModel):
    name: Optional[str] = None
    short_name: Optional[str] = None
    exam_date: Optional[str] = None  # YYYY-MM-DD
    folder_name: Optional[str] = None
    color: Optional[str] = None


class TopicCreate(BaseModel):
    subject_id: int
    name: str = Field(min_length=1, max_length=240)
    unit: str = "General"
    size_blocks: float = Field(default=1.0, ge=0.25, le=20.0)
    priority: int = Field(default=2, ge=1, le=5)
    notes: str = ""


class TopicUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=240)
    unit: Optional[str] = None
    size_blocks: Optional[float] = Field(default=None, ge=0.25, le=20.0)
    status: Optional[TaskStatus] = None
    priority: Optional[int] = Field(default=None, ge=1, le=5)
    notes: Optional[str] = None


class StudyBlockUpdate(BaseModel):
    status: Optional[BlockStatus] = None
    actual_minutes: Optional[float] = Field(default=None, ge=0, le=600)
    topic_id: Optional[int] = None
    title: Optional[str] = None
    reason: Optional[str] = None


class StudyBlockCreate(BaseModel):
    plan_date: str
    start_time: str
    end_time: str
    subject_id: Optional[int] = None
    topic_id: Optional[int] = None
    block_type: BlockType = "study"
    title: str
    planned_minutes: int = Field(default=50, ge=10, le=180)
    reason: str = "Added manually"


class ReplanRequest(BaseModel):
    from_date: Optional[str] = None
    trigger: str = "manual_replan"


class SettingsUpdate(BaseModel):
    daily_study_hours: Optional[float] = Field(default=None, ge=1, le=16)
    block_study_min: Optional[int] = Field(default=None, ge=15, le=120)
    block_break_min: Optional[int] = Field(default=None, ge=5, le=45)
    day_start: Optional[str] = None
    sleep_start: Optional[str] = None
    sleep_end: Optional[str] = None
    notifications_enabled: Optional[bool] = None
    dark_mode: Optional[bool] = None
    llm_provider: Optional[Literal["auto", "gemini", "kimi", "ollama"]] = None
    ollama_model: Optional[str] = None
    ollama_embed_model: Optional[str] = None
    rebuild_schedule: bool = False


class TimerAction(BaseModel):
    action: Literal["start", "pause", "reset", "switch_mode", "switch_phase", "link", "complete_and_log"]
    mode: Optional[TimerMode] = None
    phase: Optional[TimerPhase] = None
    subject_id: Optional[int] = None
    topic_id: Optional[int] = None
    block_id: Optional[int] = None
    now_ms: Optional[int] = None
    notes: str = ""
    mark_block_status: Optional[BlockStatus] = None


class QuizScoreRecord(BaseModel):
    subject_id: int
    topic_id: Optional[int] = None
    quiz_type: str = "manual_check"
    correct_count: int = Field(ge=0)
    total_count: int = Field(gt=0)


class ReminderCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    remind_at: str  # ISO datetime string
    subject_id: Optional[int] = None
