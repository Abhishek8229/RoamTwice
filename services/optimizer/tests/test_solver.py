"""The Jaipur fixture (Section 14A) as additive lever effects, checked against an exhaustive oracle."""

from itertools import product

from fastapi.testclient import TestClient

from app.main import app
from app.solver import Lever, Problem, solve

ORDER = ["swap-stay", "skip-cafe", "shorten-bazaar", "shorten-lunch"]


def jaipur(cancel: bool, lock: bool, delay: int) -> Problem:
    n = 4 if cancel else 5
    travelers = [f"guest-{i}" for i in range(1, n + 1)]
    stay_save = (12000 * 100 // n) - (9600 * 100 // n)
    levers = [
        Lever("swap-stay", 0, {t: stay_save for t in travelers}, 0, -stay_save * n, "stay"),
        Lever("skip-cafe", 90, {t: 500_00 for t in travelers}, 90, -500_00 * n),
        Lever("shorten-bazaar", 60, {}, 60, 0),
        Lever("shorten-lunch", 15, {}, 15, 0),
    ]
    if lock:
        levers = [l for l in levers if l.id != "skip-cafe"]
    cost = 12000 * 100 // n + 4800_00 + 500_00
    over = {t: max(0, cost - 8000_00) for t in travelers}
    need = max(0, delay - 15)  # 17:30 arrival has 15 minutes of slack to 17:45
    return Problem(levers, need, {k: v for k, v in over.items() if v > 0})


def oracle(p: Problem):
    best = None
    for mask in product([0, 1], repeat=len(p.levers)):
        chosen = [l for l, b in zip(p.levers, mask) if b]
        if sum(1 for l in chosen if l.group == "stay") > 1:
            continue
        if sum(l.gain_min for l in chosen) < p.need_min:
            continue
        if any(sum(l.saves_minor.get(t, 0) for l in chosen) < o for t, o in p.over_minor.items()):
            continue
        key = (len(chosen), sum(l.lost_min for l in chosen), sum(l.added_cost_minor for l in chosen), [ORDER.index(l.id) for l in chosen])
        if best is None or key < best[0]:
            best = (key, [l.id for l in chosen])
    return best[1] if best else None


def test_all_36_states_match_the_oracle():
    infeasible = []
    for cancel in (False, True):
        for lock in (False, True):
            for delay in range(0, 121, 15):
                p = jaipur(cancel, lock, delay)
                expected = oracle(p)
                r = solve(p)
                if expected is None:
                    assert r.status == "infeasible"
                    infeasible.append((cancel, lock, delay))
                else:
                    assert r.status == "optimal", (cancel, lock, delay, r)
                    assert sorted(r.lever_ids) == sorted(expected), (cancel, lock, delay, r.lever_ids, expected)
    assert sorted(infeasible) == [(False, True, 105), (False, True, 120), (True, True, 105), (True, True, 120)]


def test_reference_cases():
    assert solve(jaipur(True, False, 90)).lever_ids == ["skip-cafe"]
    assert sorted(solve(jaipur(True, True, 90)).lever_ids) == ["shorten-bazaar", "shorten-lunch", "swap-stay"]
    r = solve(jaipur(True, True, 120))
    assert r.status == "infeasible" and r.shortfall_min == 30


def test_http_boundary_validates_input():
    c = TestClient(app)
    assert c.get("/health").json() == {"status": "ok"}
    ok = c.post("/v1/repair", json={"levers": [{"id": "a", "gain_min": 30, "lost_min": 30, "added_cost_minor": 0}], "need_min": 20})
    assert ok.status_code == 200 and ok.json()["lever_ids"] == ["a"]
    bad = c.post("/v1/repair", json={"levers": [{"id": "a; rm -rf /", "gain_min": 30, "lost_min": 0, "added_cost_minor": 0}], "need_min": 0})
    assert bad.status_code == 422
