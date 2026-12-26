"""Sequential planning. Only the winning event changes the shared simulation."""
from time import perf_counter

from bond_jobs import checkpoint
from planner_catalog import class_group, required_weight
from bond_long import Route, make_advance, summarize


def schedule(body, snapshot, search, parse, progress, settle, cost, integer, error):
    config, source = body["plan"], body.get("scenario")
    manual = config["mode"] == "queue"
    rows = config.get("queue" if manual else "templates")
    if not isinstance(source, dict) or not isinstance(rows, list) or not rows:
        raise error("请先添加队伍或编队模板。")
    runs = integer(config.get("runs"), "目标场次", 1, 1000000)
    finale = source.get("multi_grand") is True
    enabled = config.get("enabled", list(range(1, 8)))
    if not isinstance(enabled, list) or any(j not in (*range(1, 8), 28) for j in enabled):
        raise error("终章关卡设置无效。")
    blank = source | dict(slots=[None]*6, goals=[], fixed_costs={}, teapots=0)
    _, _, roster, units, base, ap, *_ = parse(blank, snapshot)
    if finale:
        ap = 27
    if not base:
        raise error("请填写关卡基础羁绊。")
    state = progress(source, roster, units, roster.keys() & units.keys())
    missing = {sid for sid, e in state.items() if None in (e["points"], e["cap_points"], e["level"])}
    missing.update(roster.keys()-state.keys())
    bond15 = source.get("bond15", True) is True
    goals = {}
    weights = {}
    if not isinstance(source.get("goals", []), list):
        raise error("目标列表无效。")
    for g in source.get("goals", []):
        if not isinstance(g, dict):
            raise error("从者目标无效。")
        sid = integer(g.get("id"), "从者", 1, 2**31-1)
        if sid in goals or sid not in state or sid in missing:
            raise error("从者重复或进度缺失。")
        goals[sid] = integer(g.get("level"), "目标等级", 1, min(16, len(units[sid]["bondGrowth"])))
        weights[sid] = integer(g.get("weight", 2), "目标权重", 1, 5) - 1
    strict = not manual and config.get("strict") is True
    if strict and not goals:
        raise error("限制补位名单时请先选择目标从者。")
    inventory = snapshot.get("planning_inventory") or {}
    normal = inventory.get("lantern") or 0
    allow_great = snapshot["region"] == "JP"
    great = (inventory.get("great_lantern") or 0) if allow_great else 0
    credit = 6*len(goals) if config.get("shortage") == "future" else 0
    great_credit = credit if allow_great else 0
    route = Route(state, normal+credit, great+great_credit)
    pool, entries, notes = [], [], {}
    advance = make_advance(pool, units, goals, 0, settle, base, bond15, runs)

    def add(row, slots, fixed):
        scenario = blank | dict(slots=slots, fixed_costs=fixed)
        party = parse(scenario, snapshot)[0]
        ids = {m["id"] for m in party if not m["support"]}
        if not ids or ids & missing:
            raise error("队伍缺少自出从者或羁绊数据。")
        value = cost(scenario, party, units)
        if manual and value > (snapshot.get("cost_max") or 999):
            raise error(f'{row["name"]} 超出账号 COST 上限。')
        pool.append((party, ids, fixed, slots, value))
        return len(pool)-1

    for i, item in enumerate(rows):
        if not isinstance(item, dict):
            raise error("队伍格式错误。")
        job = item.get("job", 7) if finale else 0
        if finale and job not in enabled:
            continue
        row = dict(name=str(item.get("name") or f"队伍 {i+1}"), job=job, choices=[], key=i)
        slots = item.get("slots")
        if not isinstance(slots, list) or len(slots) != 6:
            raise error("队伍须包含六个位置。")
        if manual:
            row["limit"] = integer(item.get("runs", 0), "队伍场次", 0, 1000000)
            row["choices"].append(add(row, slots, item.get("fixed_costs", {})))
        else:
            filters = item.get("filters")
            if not isinstance(filters, dict):
                raise error("请设置编队限制。")
            for key in ("required_servants", "excluded_servants", "locked", "allow_capped_servants"):
                if not isinstance(filters.get(key, []), list) or any(type(n) is not int for n in filters.get(key, [])):
                    raise error("编队名单无效。")
            must = set(filters.get("required_servants", []))
            for pos in filters.get("locked", []):
                slot = slots[integer(pos, "锁定位置", 1, 6)-1]
                if isinstance(slot, dict) and slot.get("support_type", "own") == "own":
                    must.add(integer(slot.get("id"), "从者", 1, 2**31-1))
            if must - state.keys() or must & missing:
                raise error("必选从者缺少账号进度。")
            raw_weights = filters.get("required_weights", {})
            if not isinstance(raw_weights, dict) or not isinstance(filters.get("nine_exempt", []), list):
                raise error("编队设置无效。")
            row["weights"] = {n: required_weight(raw_weights[str(n)], error)-1 for n in must if str(n) in raw_weights}
            row.update(must=must, filters=filters, slots=slots)
        entries.append(row)
    if not entries:
        raise error("当前开启的关卡没有队伍。")

    alternatives = {}
    variants = {}

    def needs(sid):
        e = route.state[sid]
        return e["bond15_full"] or e["points"] >= e["cap_points"]

    def ready(sid):
        e = route.state[sid]
        cap = e["cap"]
        return not needs(sid) or (not e["bond15_full"] and 10 <= cap < goals.get(sid, 0)
                                  and (route.great if cap == 15 else route.lanterns) > 0)

    def simulate(row, index, end):
        ids = pool[index][1]
        providers = set(row.get("filters", {}).get("allow_capped_servants", [])) - row.get("must", set())
        for sid in ids:
            e = route.state[sid]
            if not ready(sid) and not ((manual or sid in providers) and bond15 and e["level"] == 15 and sid not in goals):
                notes[row["key"]] = units[sid]["name"] + " 已到上限，需换人或解锁"
                return
            if sid in goals and e["level"] >= goals[sid]:
                notes[row["key"]] = units[sid]["name"] + " 已达目标"
                return
        f = row.get("filters", {})
        stop_at_nine = ids - row.get("must", set()) - set(f.get("nine_exempt", [])) if f.get("exclude_nine") else set()
        step = advance(route, index, end, stop_at_nine)
        for sid in ids:
            if needs(sid) and step.state[sid]["cap"] == route.state[sid]["cap"] and sid not in providers and not (manual and bond15 and route.state[sid]["level"] == 15 and sid not in goals):
                notes[row["key"]] = "同时解锁所需梦火不足"
                return
        if step.credited <= route.credited:
            return
        stage = step.stages[-1]
        if route.team != -1 and route.team != index and pool[route.team][2:4] == pool[index][2:4]:
            stage["changed"] = False
            step.changes -= 1
        stage.update(name=row["name"], job=row["job"], fixed_costs=pool[index][2])
        for key, left, before in (("梦火", step.lanterns, route.lanterns), ("大梦火", step.great, route.great)):
            if left < credit and before > left:
                stage["unlocks"].append(f"本段开始前累计缺少{key} {credit-left} 个")
        return step

    deadline = perf_counter()+12
    calls = 0
    cache = {}
    reason = ""
    previous = None
    simulated = None
    def complete():
        return bool(goals) and all(route.state[sid]["level"] >= level for sid, level in goals.items())

    if manual:
        for row in entries:
            if complete():
                break
            start = route.runs
            end = min(runs, start+(row["limit"] or runs))
            while route.runs < end:
                step = simulate(row, row["choices"][0], end)
                if not step:
                    break
                route = step
                if complete() or not row["limit"]:
                    break
            if route.runs == runs:
                break
        if route.runs < runs and not complete():
            reason = "队列已结束，请追加队伍或调整解锁目标。"

    while not manual and route.runs < runs and not complete():
        checkpoint("比较当前可用队伍")
        if perf_counter() >= deadline:
            reason = "已达到搜索时间预算，可缩小模板范围后继续规划。"
            break
        pending = {sid for sid in goals if route.state[sid]["level"] < goals[sid]}
        blocked = missing | (goals.keys()-pending)
        blocked |= {sid for sid in state if sid not in missing and not ready(sid)}
        active = []
        for row in entries:
            unavailable = row["must"] & blocked
            if unavailable:
                notes[row["key"]] = "必选从者已达目标或无法解锁 · " + "、".join(units[s]["name"] for s in sorted(unavailable))
            else:
                active.append(row)
        # When inventory is tight, compare the limited-stock lineups with
        # alternatives that can run without unlocking any optional member.
        locked = {sid for sid in pending-blocked if needs(sid)}
        scarce = set()
        for special, stock in ((False, route.lanterns), (True, route.great)):
            group = {sid for sid in locked if (route.state[sid]["cap"] == 15) == special}
            if len(group) > stock:
                scarce.update(group)
        simulated = None
        cache.clear()
        # Keep enough headroom for other templates. No assumed future openings.
        reserve = set().union(*(r["must"] for r in active))
        horizon = runs-route.runs
        reserve = {sid for sid in reserve if route.state[sid]["cap_points"]-route.state[sid]["points"] <= base*3*horizon}
        options = []

        def affordable(ids):
            due = ids & locked
            special = sum(route.state[sid]["cap"] == 15 for sid in due)
            return special <= route.great and len(due)-special <= route.lanterns

        def generate(row, omit, extra):
            nonlocal simulated, calls
            settings = row["filters"] | dict(required_servants=sorted(row["must"]|extra), position_only=True,
                excluded_servants=sorted(omit), allow_capped_servants=sorted(providers),
                seconds=1, diverse=True, changes=1, loss=1000)
            key = repr(settings), repr(row["slots"])
            if key in cache:
                return cache[key]
            if perf_counter() >= deadline:
                return []
            if simulated is None:
                simulated = []
                for sid, unit in roster.items():
                    if sid in missing:
                        simulated.append(unit)
                        continue
                    e = route.state[sid]
                    cap = e["cap"]+int(sid in locked)
                    simulated.append(unit | dict(points=e["points"], level=e["level"], unlocked_cap=cap))
            calls += 1
            try:
                teams = search(blank | dict(slots=row["slots"], bond15_overrides={}), settings,
                               snapshot | dict(roster=simulated), min(.45, max(0, deadline-perf_counter())))
                cache[key] = []
                for team in teams:
                    idx = add(row, team["slots"], settings.get("fixed_costs", {}))
                    cache[key].append(idx)
                    alternatives[idx] = {g["id"]: g["replacements"] for g in team.get("per_run", [])
                                         if g.get("replacements")}
            except error as exc:
                notes[row["key"]] = str(exc)
                cache[key] = []
            return cache[key]

        def expand(idx):
            # Keep the original structure. Rebuild only its flexible seats at each event.
            party, ids, fixed, slots, value = pool[idx]
            swaps = alternatives.get(idx, {})
            if not swaps or (ids - swaps.keys()) & omit:
                return []
            limit = f.get("cost", 114)
            retained = pool[route.team][1] if previous else set()
            seats = []
            for pos, slot in enumerate(slots):
                if not slot or slot.get("support_type", "own") != "own" or slot["id"] not in swaps:
                    continue
                sid = slot["id"]
                options = [dict(id=sid, form=slot.get("form", 0), cost=value), *swaps[sid]]
                valid = []
                for candidate in options:
                    n = candidate["id"]
                    if n in omit or (sid in keep and n != sid):
                        continue
                    e = route.state[n]
                    cap = e["cap_points"]
                    if n in locked:
                        cap = units[n]["bondGrowth"][e["cap"]]
                    if n in pending:
                        cap = min(cap, units[n]["bondGrowth"][goals[n]-1])
                    valid.append((n, candidate["form"], candidate["cost"]-value,
                                  max(0, cap-e["points"])))
                if not valid:
                    return []
                seats.append((pos, valid))
            # Bound the joint search and retain a cheap path for tight budgets.
            beam = [(ids-swaps.keys(), value, (), 0)]
            for pos, valid in sorted(seats, key=lambda seat: len(seat[1])):
                paths = []
                for used, total, changes, room in beam:
                    for n, form, delta, left in valid:
                        if n in used or not affordable(used | {n}):
                            continue
                        paths.append((used | {n}, total+delta, changes+((pos,n,form),), room+left))
                if not paths:
                    return []
                def priority(path):
                    members, price, _, space = path
                    return (-sum(weights.get(n, 0) for n in members), len(members & locked), -len(members & retained), -space, price)
                paths.sort(key=priority)
                beam = paths[:8] + [min(paths, key=lambda path: path[1])]
            result = []
            for members, total, changes, _ in beam:
                if total > limit or members == ids or not keep <= members:
                    continue
                key = idx, changes
                if key not in variants:
                    trial = slots.copy()
                    for pos, n, form in changes:
                        trial[pos] = trial[pos] | dict(id=n, form=form)
                    try:
                        new = add(row, trial, fixed)
                    except error:
                        continue
                    if pool[new][4] > limit:
                        pool.pop()
                        continue
                    variants[key] = new
                result.append(variants[key])
                if len(result) == 2:
                    break
            return result

        for row in active:
            f, must = row["filters"], row["must"]
            providers = {sid for sid in f.get("allow_capped_servants", []) if bond15 and sid in state
                         and route.state[sid]["level"] == 15 and sid not in goals}
            omit = (blocked-providers) | set(f.get("excluded_servants", [])) | (reserve-must)
            if f.get("exclude_nine"):
                omit |= {n for n in state if route.state[n]["level"] == 9
                         and n not in must and n not in f.get("nine_exempt", [])}
            if strict:
                omit |= roster.keys()-pending-must-providers
            choices = [idx for idx in row["choices"] if not pool[idx][1] & omit]
            keep = set()
            if previous is row and config.get("strategy") == "local":
                keep = pool[route.team][1]-omit-must
                choices = [idx for idx in choices if keep <= pool[idx][1]]
            if not affordable(must):
                notes[row["key"]] = "必选从者同时解锁所需梦火不足"
                continue
            choices = [idx for idx in choices if affordable(pool[idx][1])]
            choices.extend(v for idx in row["choices"] for v in expand(idx))
            # Re-search on loss of the leading structure, but reserve time
            # for later events and other active quests.
            lead = row["choices"][:1]
            lost = lead and lead[0] not in choices and not expand(lead[0])
            refresh = (choices and (lost or route.runs >= row.get("refresh", 0))
                       and deadline-perf_counter() > 1 + 9*horizon/runs)
            if not choices or refresh:
                fallback = choices
                row["refresh"] = route.runs + max(80, runs//6)
                if not affordable(keep|must):
                    keep.clear()
                for extra in ([keep, set()] if keep else [set()]):
                    offered = generate(row, omit, extra)
                    choices = [idx for idx in offered if affordable(pool[idx][1])]
                    if scarce and any((pool[idx][1]-must-extra) & scarce for idx in offered):
                        # Preserve only the best affordable consumers when a
                        # candidate requires several unlocks simultaneously.
                        allowed = set(must|extra)
                        if not choices:
                            for sid in sorted(pool[offered[0]][1] & scarce,
                                              key=lambda n: (n not in reserve, n)):
                                if affordable(allowed|{sid}):
                                    allowed.add(sid)
                        choices += generate(row, omit | (scarce-allowed), extra)
                    if choices:
                        break
                # Also search a target-biased lineup before the ordinary top teams
                # crowd out lower-yield goals. Preserve all template restrictions.
                jobs = {class_group(j) for j in f.get("classes", [])}
                preferred = {n for n in pending-omit-must-extra if weights[n]
                             and (not jobs or class_group(roster[n]["class_id"]) in jobs)}
                free = 5-len(must|extra)
                if preferred and free > 0 and perf_counter() < deadline:
                    forced = set(extra)
                    ordered = sorted(preferred, key=lambda n: (-weights[n], n in locked, n))
                    for n in ordered:
                        if len(must|forced) >= 5:
                            break
                        if affordable(must|forced|{n}):
                            forced.add(n)
                    # Let the solver choose between equally weighted targets.
                    if len(preferred) >= free and len(forced-extra) == free:
                        cutoff = min(weights[n] for n in forced-extra)
                        high = {n for n in preferred if weights[n] >= cutoff}
                        bias = omit | (roster.keys()-high-must-extra)
                        forced = extra | {n for n in high if weights[n] > cutoff}
                    else:
                        bias = omit
                    biased = [idx for idx in generate(row, bias, forced) if affordable(pool[idx][1])]
                    # A full target lineup may exceed COST or available lanterns.
                    if not biased and perf_counter() < deadline:
                        first = next((n for n in ordered
                                      if affordable(must|extra|{n})), None)
                        if first is not None:
                            biased = [idx for idx in generate(row, omit, extra|{first}) if affordable(pool[idx][1])]
                    choices = biased + choices
                    if choices:
                        notes.pop(row["key"], None)
                if choices:
                    row["choices"] = list(dict.fromkeys(choices + (row["choices"] if refresh else [])))[:10]
                choices = list(dict.fromkeys(choices + fallback))
                choices.extend(v for idx in row["choices"] for v in expand(idx))
            for idx in dict.fromkeys(choices):
                step = simulate(row, idx, runs)
                if not step:
                    continue
                bonus = sum(row["weights"].get(m["id"], weights.get(m["id"], 0))*m["credited"] for m in step.stages[-1]["members"])
                gain = (step.credited-route.credited+bonus)/(step.runs-route.runs)
                spent = route.lanterns-step.lanterns+route.great-step.great
                retained = len(pool[route.team][1] & pool[idx][1]) if previous else 0
                local = config.get("strategy") == "local"
                rank = (int(local and previous is row), gain, -spent, retained, step.runs)
                options.append((rank, row, step))
        if not options:
            reason = "已达到搜索时间预算。" if perf_counter() >= deadline else "未找到后续队伍，请检查必选从者、名单和梦火。"
            break
        _, previous, route = max(options, key=lambda x: x[0])
        notes.pop(previous["key"], None)

    result = summarize(route, state, goals, units, route.runs, ap, 0, 0, normal+credit, great+great_credit, None, pool)
    result.update(requested=runs, reason=reason, searches=calls,
                  warnings=[f'{r["name"]} · {notes[r["key"]]}' for r in entries if r["key"] in notes],
                  shortage=max(0, credit-route.lanterns), great_shortage=max(0, great_credit-route.great))
    return result
