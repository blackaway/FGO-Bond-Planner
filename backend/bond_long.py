"""Event-driven, bounded search over legal teams. All progress is local to the request."""

from bond_jobs import checkpoint
from bisect import bisect_right
from dataclasses import dataclass


@dataclass
class Route:
    state: dict
    lanterns: int
    great: int
    stages: tuple = ()
    runs: int = 0
    credited: int = 0
    theoretical: int = 0
    changes: int = 0
    team: int = -1


def plan(body, snapshot, candidates, parse, progress_state, settle, integer, error):
    scenario, filters, config = (body.get(k) for k in ("scenario", "filters", "plan"))
    if not all(isinstance(v, dict) for v in (scenario, filters, config)):
        raise error("请提供编队、限制与终章规划设置。")
    mode = config.get("mode")
    if mode not in ("fixed", "auto", "global"):
        raise error("未知规划模式。")
    runs = integer(config.get("runs"), "规划场次", 1, 1000000)
    limit = 0 if mode == "fixed" else integer(config.get("changes", 5), "最大换队次数", 0, 30)
    freeze = config.get("change_cards") is False
    if filters.get("grand_battle") is True:
        scenario = scenario | {"grand_battle": True}
    blank = scenario | {"slots": [None]*6, "goals": []}
    _, _, roster, servants, base, ap, seconds, tea, lanterns, great = parse(blank, snapshot)
    if not base:
        raise error("请设置大于零的关卡基础羁绊。")
    bond15 = scenario.get("bond15", True) is True
    state = progress_state(scenario, roster, servants, roster.keys() & servants.keys())
    missing = {sid for sid, e in state.items() if e["points"] is None or e["cap_points"] is None or e["level"] is None}
    missing.update(roster.keys() - state.keys())
    goals = {}
    if not isinstance(scenario.get("goals", []), list):
        raise error("目标列表无效。")
    for goal in scenario.get("goals", []):
        if not isinstance(goal, dict):
            raise error("目标格式无效。")
        sid = integer(goal.get("id"), "从者", 1, 2**31-1)
        if sid not in state or sid in missing or sid in goals:
            raise error("目标从者重复或缺少进度。")
        goals[sid] = integer(goal.get("level"), "目标等级", 1, min(16, len(servants[sid]["bondGrowth"])))
    if not isinstance(scenario.get("slots"), list) or len(scenario["slots"]) != 6:
        raise error("需要六个编队位置。")
    for key in ("locked", "required_servants", "excluded_servants"):
        if not isinstance(filters.get(key, []), list) or any(type(i) is not int for i in filters.get(key, [])):
            raise error("编队限制无效。")
    required = set(filters.get("required_servants", []))
    pinned = {slot.get("id") for i, slot in enumerate(scenario["slots"], 1)
              if i in filters.get("locked", []) and isinstance(slot, dict) and slot.get("support_type","own") == "own"}
    if missing & (pinned | required):
        raise error("锁定或必选从者的当前羁绊资料不完整。")
    excluded = set(filters.get("excluded_servants", [])) | missing
    allowed = filters.get("allow_capped_servants", [])
    if not isinstance(allowed, list) or any(type(i) is not int for i in allowed):
        raise error("已满从者设置无效。")
    # At a locked threshold, a pending goal can immediately spend an available item.
    unlockable = {sid for sid in goals if goals[sid] > state[sid]["cap"] >= 10
                  and not state[sid]["bond15_full"] and (great if state[sid]["cap"] == 15 else lanterns)}
    source = scenario | {"goals": [], "teapots": 0}
    pool, seen, queried = [], set(), set()

    def pending(route):
        return {sid for sid, level in goals.items() if route.state[sid]["level"] < level}

    def generate(must, omit, optional=False, route=None):
        omit = omit - must - pinned - required
        key = frozenset(must), frozenset(omit)
        if key in queried or len(queried) >= 8:
            return
        queried.add(key)
        settings = filters | {"required_servants": sorted(required | must),
                              "excluded_servants": sorted(excluded | omit),
                              "allow_capped_servants": sorted(set(allowed) | unlockable),
                              "diverse": True, "changes": 1, "loss": 1000, "seconds": 1}
        try:
            remaining = route.state if route else state
            elapsed = route.runs if route else 0
            units = runs - elapsed + max(0, min(tea, runs) - elapsed)
            capacity = {sid: max(0, e["cap_points"]-e["points"]) for sid,e in remaining.items()
                        if sid not in missing and not e["bond15_full"]}
            teams = candidates(source, settings, (units, capacity))
        except error:
            if not optional:
                raise
            return
        for item in teams:
            slots = item["slots"]
            signature = tuple(tuple(sorted(slot.items())) if slot else () for slot in slots)
            if signature in seen:
                continue
            seen.add(signature)
            party = parse(blank | {"slots": slots}, snapshot)[0]
            members = {r["id"] for r in party if not r["support"]}
            cards = tuple(sorted((e["support"], e["id"]) for e in item["equips"]))
            pool.append((party, members, cards, slots, item["cost"]))

    initial = Route(state, lanterns, great)
    generate(pending(initial), set())
    if not pool:
        raise error("未找到起始阵容，请检查必选、目标、锁位和 COST 限制。")
    # Include durable alternatives that may rank below all one-run winners.
    horizon = base * (runs + min(tea, runs))
    fragile = {sid for sid, e in state.items() if sid not in missing and
               0 < e["cap_points"] - e["points"] < horizon * 2}
    if fragile and any(members & fragile for _, members, *_ in pool):
        generate(pending(initial), fragile, True)
        # Even if every member would cap, search among the largest remaining capacities.
        if len(fragile) > 20:
            durable = sorted(fragile, key=lambda sid: state[sid]["points"]-state[sid]["cap_points"])
            generate(pending(initial), set(durable[max(15,len(durable)//4):]), True)
        near = {sid for sid in fragile if state[sid]["cap_points"] - state[sid]["points"] < horizon}
        if near and near != fragile:
            generate(pending(initial), near, True)

    advance = make_advance(pool, servants, goals, tea, settle, base, bond15, runs)

    def finish(route, index):
        while route.runs < runs:
            route = advance(route, index, runs)
        return route

    def rank(route):
        return route.credited, -route.changes, -route.theoretical, -pool[route.team][4]

    fixed = max((finish(initial, i) for i in range(len(pool))), key=rank)
    best = fixed
    frontier = [initial] if limit else []
    # Compare complete continuations even when paths reach events at different runs.
    # Look ahead across several alternative event boundaries with a bounded beam.
    width = 5 if mode == "global" else 1
    while frontier:
        branches = []
        for route in frontier:
            must = pending(route)
            if route.team >= 0:
                capped = {sid for sid, e in route.state.items() if sid not in missing and
                          (e["bond15_full"] or e["points"] >= e["cap_points"])}
                if route.stages[-1]["events"] == ["调整阵容节点"]:
                    almost = {m["id"] for m in route.stages[-1]["members"] if
                              route.state[m["id"]]["cap_points"] - route.state[m["id"]]["points"] <=
                              m["theoretical"] // (route.stages[-1]["end"]-route.stages[-1]["start"]+1)}
                    generate(must, capped | almost, True, route)
                elif capped & pool[route.team][1] or must != pending(initial):
                    generate(must, capped, True, route)
            for i, (_, members, cards, _, _) in enumerate(pool):
                if not must <= members or (freeze and route.team >= 0 and cards != pool[route.team][2]):
                    continue
                if route.team >= 0 and i != route.team and route.changes >= limit:
                    continue
                step = advance(route, i, runs)
                complete = finish(step, i)
                best = max(best, complete, key=rank)
                # A change immediately before overflow may save more than it costs.
                if width > 1 and step.runs - route.runs > 1 and step.changes < limit and any(
                        "触顶" in event for event in step.stages[-1]["events"]):
                    early = advance(route, i, step.runs - 1)
                    branches.append((rank(complete), early))
                if step.runs == runs or step.changes >= limit:
                    continue
                priority = (step.credited-route.credited)/(step.runs-route.runs)
                branches.append((rank(complete) if width > 1 else (priority, *rank(complete)), step))
        branches.sort(key=lambda pair: pair[0], reverse=True)
        frontier, distinct = [], set()
        for _, r in branches:
            signature = (r.team, r.runs, r.changes, r.lanterns, r.great,
                         tuple((sid, e["points"], e["cap"]) for sid, e in r.state.items() if e is not state[sid]))
            if signature not in distinct:
                distinct.add(signature)
                frontier.append(r)
                if len(frontier) == width:
                    break

    return summarize(best, state, goals, servants, runs, ap, seconds, tea, lanterns, great, fixed.credited, pool)


def make_advance(pool, servants, goals, tea, settle, base, bond15, runs):
    def advance(route, index, stop, stop_at_nine=()):
        checkpoint("推演换队与羁绊变化")
        party, ids, _, slots, cost = pool[index]
        progress = route.state.copy()
        ordinary, special = route.lanterns, route.great
        notices = []
        for sid in goals:
            if sid not in ids:
                continue
            e = progress[sid]
            cap = e["cap"]
            if (e["bond15_full"] or e["points"] < e["cap_points"] or cap >= goals[sid]
                    or cap < 10 or not (special if cap == 15 else ordinary)):
                continue
            special -= int(cap == 15)
            ordinary -= int(cap != 15)
            progress[sid] = e | {"cap": cap + 1, "cap_points": servants[sid]["bondGrowth"][cap]}
            notices.append(f'{servants[sid]["name"]} · 解锁至 {cap+1} 级')
        boosted = route.runs < tea
        gains = settle(party, progress, base, boosted, bond15)
        checkpoints = [(stop - route.runs, "规划结束" if stop == runs else "调整阵容节点")]
        if boosted:
            checkpoints.append((tea - route.runs, "茶壶用完"))
        for g in gains:
            sid, unit = g["id"], g["theoretical"]
            e = progress[sid]
            growth = servants[sid]["bondGrowth"]
            if not g["credited"] or not unit:
                continue
            marks = [(e["cap_points"], "触顶")]
            if sid in stop_at_nine and len(growth) >= 9:
                marks.append((growth[8], "达到羁绊 9"))
            if sid in goals:
                marks.append((growth[goals[sid]-1], "达到目标"))
            if bond15 and e["level"] < 15 and len(growth) >= 15:
                marks.append((growth[14], "获得羁绊 15 加成"))
            for threshold, label in marks:
                if e["points"] < threshold <= e["cap_points"]:
                    checkpoints.append(((threshold-e["points"]+unit-1)//unit, g["name"]+" · "+label))
        length = min(n for n, _ in checkpoints)
        outcomes = []
        for g in gains:
            sid = g["id"]
            e = progress[sid]
            raw = length * g["theoretical"]
            earned = 0 if e["bond15_full"] else min(raw, max(0, e["cap_points"] - e["points"]))
            points = e["points"] + earned
            level = max(e["level"], min(e["cap"], bisect_right(servants[sid]["bondGrowth"], points))) if earned else e["level"]
            progress[sid] = e | {"points": points, "level": level}
            outcomes.append(dict(id=sid, name=g["name"], theoretical=raw, credited=earned, level=level))
        actual = sum(o["credited"] for o in outcomes)
        raw = sum(o["theoretical"] for o in outcomes)
        changed = route.team not in (-1, index)
        stage = dict(start=route.runs+1, end=route.runs+length, slots=slots, cost=cost, changed=changed,
                     tea=boosted, events=[msg for n, msg in checkpoints if n == length], unlocks=notices,
                     credited=actual, theoretical=raw, members=outcomes)
        return Route(progress, ordinary, special, route.stages+(stage,), route.runs+length,
                     route.credited+actual, route.theoretical+raw, route.changes+changed, index)

    return advance


def summarize(best, state, goals, servants, runs, ap, seconds, tea, lanterns, great, baseline, pool):
    totals = {}
    reached = {sid: 0 for sid in goals if state[sid]["level"] >= goals[sid]}
    for stage in best.stages:
        for m in stage["members"]:
            sid = m["id"]
            record = totals.setdefault(sid, dict(id=sid, name=m["name"], start=state[sid]["level"],
                                                 credited=0, theoretical=0))
            record["credited"] += m["credited"]
            record["theoretical"] += m["theoretical"]
            record["level"] = m["level"]
            if sid in goals and m["level"] >= goals[sid]:
                reached.setdefault(sid, stage["end"])
    for sid, record in totals.items():
        entry = best.state[sid]
        level = entry["level"]
        growth = servants[sid]["bondGrowth"]
        low = growth[level-1] if level else 0
        full = level >= entry["cap"] or entry["bond15_full"]
        high = low if full else growth[level]
        record["remaining"] = max(0, high-entry["points"])
        record["percent"] = 100 if full else round(max(0,min(1,(entry["points"]-low)/max(1,high-low)))*100,1)
        record["appearances"] = sum(s["end"]-s["start"]+1 for s in best.stages
                                    if any(m["id"]==sid for m in s["members"]))
    return dict(runs=runs, ap=runs*ap, seconds=runs*seconds, tea=min(runs,tea),
                lanterns=lanterns-best.lanterns, great=great-best.great, changes=best.changes,
                credited=best.credited, theoretical=best.theoretical, baseline=baseline,
                stages=best.stages, members=list(totals.values()), candidates=len(pool),
                goals=[dict(id=sid, name=servants[sid]["name"], level=level, run=reached.get(sid)) for sid,level in goals.items()])
