"""Repair selection as a small 0/1 program.

The TypeScript engine measures each permitted lever's effect against the disrupted plan
(minutes gained before the binding connection, money saved per traveler, experience minutes
lost). This module picks the lexicographically best subset:

    1. fewest changes, 2. fewest lost experience minutes, 3. lowest added spend,
    4. stable tie-break by lever order.

Effects are assumed additive. That holds for sequential chains; anything else is caught
because the caller revalidates every proposal with the deterministic engine.
"""

from __future__ import annotations

from dataclasses import dataclass
from time import perf_counter

from ortools.sat.python import cp_model


@dataclass(frozen=True)
class Lever:
    id: str
    gain_min: int
    saves_minor: dict[str, int]
    lost_min: int
    added_cost_minor: int
    group: str | None = None  # mutually exclusive group (e.g. one stay swap per charge)


@dataclass(frozen=True)
class Problem:
    levers: list[Lever]
    need_min: int
    over_minor: dict[str, int]
    max_seconds: float = 2.0


@dataclass(frozen=True)
class Result:
    status: str  # optimal | feasible | infeasible | timed_out | insufficient_data
    lever_ids: list[str]
    objective: list[int]
    wall_ms: float
    shortfall_min: int


def solve(p: Problem) -> Result:
    started = perf_counter()
    if any(l.gain_min < 0 for l in p.levers) and p.need_min > 0 and not p.levers:
        return Result("insufficient_data", [], [], 0.0, p.need_min)
    m = cp_model.CpModel()
    x = [m.new_bool_var(f"x{i}") for i in range(len(p.levers))]
    m.add(sum(l.gain_min * x[i] for i, l in enumerate(p.levers)) >= p.need_min)
    for traveler, over in p.over_minor.items():
        m.add(sum(l.saves_minor.get(traveler, 0) * x[i] for i, l in enumerate(p.levers)) >= over)
    groups: dict[str, list[int]] = {}
    for i, l in enumerate(p.levers):
        if l.group:
            groups.setdefault(l.group, []).append(i)
    for idx in groups.values():
        m.add(sum(x[i] for i in idx) <= 1)

    n = len(p.levers)
    max_lost = sum(max(0, l.lost_min) for l in p.levers) + 1
    max_cost = sum(abs(l.added_cost_minor) for l in p.levers) + 1
    tie = 2**n
    # Lexicographic objective as one weighted sum with non-overlapping ranges.
    w_tie = 1
    w_cost = tie
    w_lost = w_cost * (2 * max_cost + 1)
    w_changes = w_lost * (max_lost + 1)
    objective = sum(
        x[i] * (w_changes + w_lost * l.lost_min + w_cost * l.added_cost_minor + w_tie * (2 ** (n - 1 - i)))
        for i, l in enumerate(p.levers)
    )
    m.minimize(objective)
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = p.max_seconds
    solver.parameters.num_workers = 1  # deterministic
    solver.parameters.random_seed = 0
    st = solver.solve(m)
    wall = (perf_counter() - started) * 1000
    if st == cp_model.INFEASIBLE:
        best_gain = sum(max(0, l.gain_min) for l in p.levers)
        return Result("infeasible", [], [], wall, max(0, p.need_min - best_gain))
    if st not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return Result("timed_out", [], [], wall, 0)
    chosen = [l for i, l in enumerate(p.levers) if solver.value(x[i])]
    return Result(
        "optimal" if st == cp_model.OPTIMAL else "feasible",
        [l.id for l in chosen],
        [len(chosen), sum(l.lost_min for l in chosen), sum(l.added_cost_minor for l in chosen)],
        wall,
        0,
    )
