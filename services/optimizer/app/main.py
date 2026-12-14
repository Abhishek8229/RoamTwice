"""HTTP boundary for the optimizer. Receives minimal, validated numeric constraints only —
no names, places, budgets in clear text or free text — and returns typed candidate IDs."""

from __future__ import annotations

from fastapi import FastAPI
from pydantic import BaseModel, Field

from .solver import Lever, Problem, solve

app = FastAPI(title="RoamTwice optimizer", version="0.1.0", docs_url=None, redoc_url=None)

ID = Field(min_length=1, max_length=120, pattern=r"^[A-Za-z0-9._:-]+$")


class LeverIn(BaseModel):
    id: str = ID
    gain_min: int = Field(ge=-1440, le=1440)
    saves_minor: dict[str, int] = Field(default_factory=dict, max_length=50)
    lost_min: int = Field(ge=0, le=1440)
    added_cost_minor: int = Field(ge=-10_000_000, le=10_000_000)
    group: str | None = Field(default=None, max_length=120)


class ProblemIn(BaseModel):
    levers: list[LeverIn] = Field(max_length=64)
    need_min: int = Field(ge=0, le=2880)
    over_minor: dict[str, int] = Field(default_factory=dict, max_length=50)
    max_seconds: float = Field(default=2.0, gt=0, le=10)


class ResultOut(BaseModel):
    status: str
    lever_ids: list[str]
    objective: list[int]
    wall_ms: float
    shortfall_min: int
    solver: str = "ortools-cp-sat"


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/v1/repair", response_model=ResultOut)
def repair(problem: ProblemIn) -> ResultOut:
    r = solve(
        Problem(
            levers=[Lever(**l.model_dump()) for l in problem.levers],
            need_min=problem.need_min,
            over_minor=problem.over_minor,
            max_seconds=problem.max_seconds,
        )
    )
    return ResultOut(**r.__dict__)
