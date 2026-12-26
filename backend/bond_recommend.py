"""Bounded search over account-owned servants and craft essences."""

from bond_jobs import checkpoint
from itertools import combinations, islice, product
from time import perf_counter
from bond_calculator import form_traits, matches
from bond_groups import RosterGroups
from bond_knapsack import combinations_with_chains, solve_knapsack, unconditional_chains
from bond_exact import solve_exact
from planner_catalog import MASH, MASH_FIVE, MASH_PASSIVE, finale_form
from planner_catalog import required_weight, HEROIC_PINNACLE_MASH, grand_classes, canonical_ce, class_group, planning_effects, support_ce_allowed, unconditional_five_percent


def _display_key(slots, generic_costs):
    """Ignore positions only after scoring. Keep forms and the two CE pools distinct."""
    members, own, support = [], [], []
    for slot in slots:
        if not slot:
            continue
        kind = slot.get("support_type", "own")
        members.append((kind, slot["id"], slot.get("form", 0)))
        for key in ("ce_id", "extra_ce_id"):
            ce = slot.get(key)
            if not ce:
                continue
            if kind != "own":
                support.append(ce)
            else:
                own.append((1, generic_costs[ce]) if ce in generic_costs else (0, ce))
    return tuple(sorted(members)), tuple(sorted(own)), tuple(sorted(support))


def _pick_teams(teams, filters):
    """Keep the best team and enforce the distance constraint across all five."""
    if filters.get("diverse") is not True or not teams:
        return teams[:5]
    loss = filters.get("loss", 10)
    changes = filters.get("changes", 1)
    minimum = teams[0]["score"] * 1000 - abs(teams[0]["score"]) * loss
    teams = [t for t in teams if t["score"] * 1000 >= minimum]
    if not changes:
        return teams[:5]
    unique = {}
    for team in teams:
        ids = frozenset((s["id"], s.get("form", 0) if filters.get("form_variants") else None)
                        for s in team["slots"] if s and s.get("support_type", "own") == "own")
        unique.setdefault(ids, team)
    members = list(unique)

    def distance(i, j):
        return max(len(members[i]), len(members[j])) - len(members[i] & members[j])

    # Prefer disjoint teams. If that gets stuck, undo secondary choices only.
    best = [0]
    remaining = 1500

    def visit(chosen, candidates):
        nonlocal best, remaining
        if len(chosen) > len(best):
            best = chosen
        if len(best) == 5 or not remaining or len(chosen) + len(candidates) <= len(best):
            return
        remaining -= 1
        if remaining % 64 == 0:
            checkpoint()
        feasible = []
        for i, previous in candidates:
            gap = min(previous, distance(i, chosen[-1]))
            if gap >= changes:
                feasible.append((i, gap))
        if len(chosen) + len(feasible) <= len(best):
            return
        feasible.sort(key=lambda item: (-item[1], item[0]))
        for k, (i, _) in enumerate(feasible):
            if len(best) == 5 or not remaining or len(chosen) + len(feasible) - k <= len(best):
                break
            visit(chosen + [i], feasible[k+1:])

    visit([0], [(i, 5) for i in range(1, len(members))])
    return [unique[members[i]] for i in best]


def _global_proof(proofs, best):
    viable = [p for p in proofs if p["status"] != "infeasible"]
    upper = None
    if not viable and best is None:
        status = "infeasible"
    elif not viable or any(p["upper_bound"] is None for p in viable):
        status = "unresolved"
    else:
        upper = max(p["upper_bound"] for p in viable)
        if best is not None and upper < best:
            status, upper = "unresolved", None
        else:
            status = "optimal" if upper == best else "bounded"
    return {"status": status, "upper_bound": upper,
            "absolute_gap": upper - best if upper is not None and best is not None else None}


def recommend(body, snapshot, metadata, parse, settle, overrides_for, integer, error, effects, *, horizon=None, own_count=5, ce_limit=None, index=None, time_budget=None, merge_equivalent=False, history=()):
    checkpoint("筛选从者与礼装")
    effects = planning_effects(effects)
    started = perf_counter()
    scenario = body.get("scenario")
    filters = body.get("filters", {})
    if not isinstance(scenario, dict) or not isinstance(filters, dict):
        raise error("推荐需要队伍配置和限制条件。")
    multi = scenario.get("multi_grand") is True
    grand = filters.get("grand_battle") is True or scenario.get("grand_battle") is True
    if multi and grand:
        raise error("冠位战与终章不能同时开启。")
    scenario = scenario | {"grand_battle": grand}
    # Smaller synthetic limits are used only by the exhaustive benchmark. Never
    # read the old count/equip_count fields from an HTTP request or preset.
    if ce_limit is None:
        ce_limit = own_count + (own_count if multi else int(grand))
    seconds = integer(filters.get("seconds", 60 if filters.get("verify") else 5), "搜索秒数", 1, 60)
    deadline = started + (seconds if time_budget is None else min(seconds, time_budget))
    diverse = filters.get("diverse") is True
    integer(filters.get("loss", 10), "允许损失千分比", 0, 1000)
    changes = integer(filters.get("changes", 1), "更换人数", 0, 5)
    slots = scenario.get("slots")
    if not isinstance(slots, list) or len(slots) != 6:
        raise error("请提供六个编队位置。")

    def ids(key):
        values = filters.get(key, [])
        if not isinstance(values, list) or len(values) > 1000:
            raise error("限制列表无效。")
        return {integer(value, key, 1, 2**31 - 1) for value in values}

    locked = ids("locked")
    if locked - set(range(1, 7)):
        raise error("锁定位置必须在 1 至 6 之间。")
    fixed_costs = filters.get("fixed_costs", {})
    if not isinstance(fixed_costs, dict) or set(fixed_costs) - set(map(str, range(1, 7))):
        raise error("固定礼装位置无效。")
    fixed_costs = {int(key) - 1: integer(value, "固定礼装 COST", 0, 99)
                   for key, value in fixed_costs.items()}

    # Within a row every open, unreserved seat is interchangeable. Explicit
    # support slots (including story supports) must stay exactly where supplied.
    positions = [None]
    if not any(isinstance(s, dict) and s.get("support_type", "own") != "own" for s in slots):
        free = [i for i in range(6) if i + 1 not in locked and i not in fixed_costs]
        if not free:
            raise error("请为助战保留一个位置。")
        positions = [free[-1]]
        if free[0] < 3 <= free[-1]:
            positions.append(max(i for i in free if i < 3))

    # Only support placement changes. Cache the per-form effects within this request.
    projections = {"support_positions": positions, "cross": [], "show_swaps": horizon is None and (time_budget is None or merge_equivalent)}
    projections["history"] = history
    projections["merge"] = merge_equivalent
    projections["deferred"] = {} if merge_equivalent and time_budget is not None and len(positions)>1 else None
    static = index
    branches = []
    for index, position in enumerate(positions):
        checkpoint()
        now = perf_counter()
        if branches and now >= deadline:
            break
        # The first row pays the shared preparation cost.
        share = .50 if multi else .60
        end = now + (deadline - now) * share if not index and len(positions) == 2 else deadline
        branches.append(_solve_position(
            scenario, filters, snapshot, metadata, parse, settle, overrides_for, integer, error, effects,
            horizon=horizon, ids=ids, locked=locked, fixed_costs=fixed_costs, auto_support=position,
            own_count=own_count, ce_limit=ce_limit, deadline=end, diverse=diverse, changes=changes, projections=projections, static=static))
    if len(positions) == 1:
        return branches[0]

    # Branches have distinct support rows and are internally deduplicated.
    teams = sorted((t for b in branches for t in b["results"]), key=lambda t: (-t["score"], t["cost"]))
    # Cross-row candidates are scored with their actual support position. They
    # belong to the combined search, never to either single-row proof.
    if horizon is None:
        distinct = {}
        for team in sorted(teams + projections["cross"], key=lambda t: (-t["score"], t["cost"])):
            key = _display_key(team["slots"], projections["generic_costs"])
            if projections["merge"]:
                role = projections["roles"][id(team)]
                if role in distinct:
                    continue
                distinct[role] = None
            distinct.setdefault(key, team)
        teams = [t for t in distinct.values() if t is not None]
    # Keep both shortlists for simulation, including the high-capacity alternatives.
    results = teams if horizon is not None else _pick_teams(teams, filters)
    if projections["deferred"] is not None:
        for result in results:
            projections["deferred"][id(result)]()
    proofs = [b["proof"] for b in branches]
    if len(branches) < len(positions):
        proofs.append({"status": "unresolved", "upper_bound": None})
    proof = _global_proof(proofs, results[0]["score"] if results else None)
    if results and proof["upper_bound"] is not None and results[0]["score"] > proof["upper_bound"]:
        proof = dict(status="unresolved", upper_bound=None, absolute_gap=None)
    timing = {k: sum(b["timing"][k] for b in branches) for k in branches[0]["timing"]}
    timing["total"] = round(1000 * (perf_counter() - started))
    stats = dict(branches[0]["pruning"])
    for branch in branches[1:]:
        for k, value in branch["pruning"].items():
            if k == "inactive_ids":
                stats[k] = sorted(set(stats[k]) | set(value))
            elif k not in ("compressed", "groups", "cached_forms"):
                stats[k] += value
    methods = {b["method"] for b in branches}
    return dict(branches[0], results=results, evaluated=sum(b["evaluated"] for b in branches),
                method=branches[0]["method"] if len(methods) == 1 else "hybrid",
                proof=proof, truncated=proof["status"] != "optimal", timing=timing, pruning=stats)


def _solve_position(scenario, filters, snapshot, metadata, parse, settle, overrides_for, integer, error, effects,
                    *, horizon, ids, locked, fixed_costs, auto_support, own_count, ce_limit,
                    deadline, diverse, changes, projections, static):
    started = perf_counter()
    seconds = max(0, deadline - started)
    # A long run retains the short search's feasible lineups as a lower bound.
    warm = None
    if seconds >= 7 and horizon is None and len(snapshot["roster"]) > 80:
        warm = _solve_position(
            scenario, filters, snapshot, metadata, parse, settle, overrides_for, integer, error, effects,
            horizon=horizon, ids=ids, locked=locked, fixed_costs=fixed_costs, auto_support=auto_support,
            own_count=own_count, ce_limit=ce_limit, deadline=started + (3 if auto_support == 5 else 2),
            diverse=diverse, changes=changes, projections=projections, static=static)
        if not warm["truncated"]:
            return warm
        started = perf_counter()
        seconds = max(0, deadline - started)
    slots = scenario["slots"]
    required = ids("required_servants")
    excluded = ids("excluded_servants")
    raw_weights = filters.get("required_weights", {})
    if not isinstance(raw_weights, dict):
        raise error("必选从者权重无效。")
    weights = {sid: required_weight(raw_weights[str(sid)], error)
               for sid in required if str(sid) in raw_weights and raw_weights[str(sid)] != 1}
    allow_capped = ids("allow_capped_servants")
    classes = {class_group(cid) for cid in ids("classes")}
    allowed_jobs = grand_classes(scenario, error)
    if allowed_jobs:
        classes = set(allowed_jobs)
    required_ce = {canonical_ce(ce) for ce in ids("required_equips")}
    if required_ce - {ce for ce, mlb, support in effects if mlb and not support}:
        raise error("必选礼装须具备常驻羁绊加成效果。")
    excluded_ce = {canonical_ce(ce) for ce in ids("excluded_equips")}
    excluded_support = {canonical_ce(ce) for ce in ids("excluded_support")}
    budget = integer(filters.get("cost", 114), "COST 上限", 0, 999)
    multi = scenario.get("multi_grand") is True
    goals = scenario.get("goals", [])
    if not isinstance(goals, list) or any(not isinstance(goal, dict) for goal in goals):
        raise error("目标格式无效。")
    required.update(integer(goal.get("id"), "目标从者 ID", 1, 2**31 - 1) for goal in goals)
    if required & excluded or required_ce & excluded_ce:
        raise error("必选和排除条件冲突。")
    requested_forms = filters.get("required_forms", {})
    roster_forms = {str(row["servant_id"]): row["forms"] for row in snapshot["roster"]}
    if multi and str(MASH) in roster_forms:
        roster_forms[str(MASH)] = {**roster_forms[str(MASH)], str(MASH_FIVE[0]): "圣骑士"}
    required_keys = {str(sid) for sid in required}
    if not isinstance(requested_forms, dict) or any(
        sid not in required_keys or type(form) is not int or str(form) not in roster_forms.get(sid, {})
        for sid, form in requested_forms.items()
    ):
        raise error("必选从者的形态配置无效，或该形态尚未在账号中解锁。")
    required_forms = {int(sid): form for sid, form in requested_forms.items()}
    if multi and MASH in required_forms:
        required_forms[MASH] = finale_form(required_forms[MASH])
    fixed = [None] * 6
    for i, slot in enumerate(slots):
        if i + 1 in locked:
            if not slot:
                raise error("请先配置锁定位置。")
            fixed[i] = slot
            if filters.get("position_only") is True and isinstance(slot, dict) and slot.get("support_type", "own") == "own":
                fixed[i] = {key: value for key, value in slot.items() if key not in {
                    "ce_id", "mlb", "extra_ce_id", "extra_mlb", "grand",
                }}
        elif isinstance(slot, dict) and slot.get("support_type", "own") != "own":
            fixed[i] = slot
        if isinstance(fixed[i], dict) and fixed[i].get("support_type", "own") == "own":
            sid = fixed[i].get("id")
            if sid in required_forms:
                fixed[i] = fixed[i] | {"form": required_forms[sid]}
    support_lock = canonical_ce(integer(filters.get("support_ce", 0), "锁定助战礼装 ID", 0, 2**31 - 1))
    extra_support_lock = canonical_ce(integer(filters.get("extra_support_ce", 0), "第二张锁定助战礼装 ID", 0, 2**31 - 1))
    grand_battle = multi or scenario["grand_battle"]
    double_support = scenario.get("double_support", True) is True if multi else grand_battle
    if extra_support_lock and not double_support:
        raise error("请先开启第二张助战礼装。")
    if auto_support is not None:
        fixed[auto_support] = {"id": 0, "support_type": "friend"}
    reserved_support = False
    fixed_costs = fixed_costs.copy()
    for i, slot in enumerate(fixed):
        if isinstance(slot, dict):
            slot = fixed[i] = slot | {key: canonical_ce(slot[key]) for key in ("ce_id", "extra_ce_id")
                                     if type(slot.get(key)) is int}
        if isinstance(slot, dict) and slot.get("support_type", "own") != "own":
            if support_lock:
                slot = fixed[i] = slot | {"ce_id": support_lock}
            if extra_support_lock:
                slot = fixed[i] = slot | {"extra_ce_id": extra_support_lock}
            if not double_support and slot.get("extra_ce_id"):
                slot = fixed[i] = slot | {"extra_ce_id": 0}
            if slot.get("extra_ce_id"):
                if slot.get("ce_id") == slot["extra_ce_id"]:
                    raise error("两张助战礼装必须不同。")
                slot = fixed[i] = slot | {"grand": True}
            if {slot.get("ce_id"), slot.get("extra_ce_id")} & excluded_support:
                raise error("当前助战礼装已被排除。")
            if any(not support_ce_allowed(slot[key], effects) for key in ("ce_id", "extra_ce_id") if slot.get(key)):
                raise error("助战礼装池已排除英灵逢魔和纯 5% 羁绊加成礼装；请选择其他助战礼装。")
            if i in fixed_costs:
                if slot.get("ce_id"):
                    raise error("助战普通槽已固定非羁绊礼装，不能再锁定羁绊礼装。")
                reserved_support = True
                del fixed_costs[i]
            fixed[i] = slot | {"mlb": True, "extra_mlb": True}
    if multi:
        for i, slot in enumerate(fixed):
            if slot and slot.get("id") == MASH:
                fixed[i] = slot | {"form": finale_form(slot.get("form", 0))}
    seed = scenario | {"slots": fixed, "goals": []}
    party, _, roster, servants, base, _, _, teapots, _, _ = parse(seed, snapshot)
    if not base:
        raise error("自动组队需要大于 0 的关卡基础羁绊。")
    # parse_scenario has checked ownership, class uniqueness and the two Extra seats.
    single_crown = scenario["grand_battle"] and "grand_ids" in scenario
    crowns = frozenset(scenario.get("grand_ids", [])) if multi or single_crown else None
    fixed_own = {row["id"] for row in party if not row["support"]}
    servant_meta = metadata["servant"]
    equip_meta = metadata["equip"]
    if allowed_jobs and any(class_group(roster.get(sid, {}).get("class_id")) not in allowed_jobs
                            for sid in required | fixed_own):
        raise error("必选或锁定从者不符合冠位战职阶限制。")
    if fixed_own & excluded:
        raise error("锁定位置包含已排除的从者。")
    inventory = snapshot["owned_equips"] or {}
    if multi and snapshot.get("region") == "CN" and HEROIC_PINNACLE_MASH in required_ce:
        inventory = inventory | {str(HEROIC_PINNACLE_MASH): 1}

    def own_equips(team):
        return {slot[key] for slot in team if slot and slot.get("support_type", "own") == "own"
                for key in ("ce_id", "extra_ce_id") if slot.get(key)}

    fixed_equips = own_equips(fixed)
    if fixed_equips - {ce for ce, mlb, aid in effects if mlb and not aid}:
        raise error("锁定位置包含不参与组队的礼装。")
    if fixed_equips & excluded_ce:
        raise error("锁定位置包含已排除的礼装。")
    if any(fixed[i] and fixed[i].get("ce_id") for i in fixed_costs):
        raise error("同一位置不能同时锁定羁绊礼装和非羁绊礼装。")

    def servant_cost(sid, form):
        if multi and sid == MASH:
            return 16
        meta = servant_meta.get(str(sid))
        if meta is None:
            raise error("当前区服缺少从者 COST 资料。")
        form = str(form)
        costume = servants[sid]["costumes"].get(form)
        form_cost = meta["forms"].get(form, meta["cost"])
        return meta["forms"].get(str(costume["id"]), form_cost) if costume else form_cost

    def total_cost(team):
        value = sum(fixed_costs.values())
        for slot in team:
            if not slot or slot.get("support_type", "own") != "own":
                continue
            value += servant_cost(slot["id"], slot.get("form", 0))
            for key in ("ce_id", "extra_ce_id"):
                if not slot.get(key) or (grand_battle and key == "extra_ce_id"):
                    continue
                card = equip_meta.get(str(slot[key]))
                if card is None:
                    raise error("当前区服缺少编队 COST 资料。")
                value += card["cost"]
        return value

    open_slots = [i for i, slot in enumerate(fixed) if slot is None]
    count = own_count - len(fixed_own)
    if not 0 <= count <= len(open_slots) or sum(i in open_slots for i in fixed_costs) > count:
        raise error("从者数量、锁定位置与固定礼装位置冲突。")
    positions = sorted(open_slots, key=lambda i: (i not in fixed_costs, i))[:count]
    if len(required - fixed_own) > count:
        raise error("必选从者多于可用位置。")
    if len(fixed_equips | required_ce) + len(fixed_costs) > ce_limit:
        raise error("必选礼装多于可用礼装槽。")
    state = {}
    overrides = overrides_for(scenario, roster)
    if filters.get("exclude_nine"):
        exempt = ids("nine_exempt") | required | fixed_own
        excluded.update(sid for sid, row in roster.items() if row.get("level") == 9 and sid not in exempt)
    auto_excluded = set()
    for sid, progress in roster.items():
        growth = servants.get(sid, {}).get("bondGrowth", [])
        cap = progress["unlocked_cap"]
        if overrides.get(sid) is False and cap == 15 and len(growth) >= 16:
            cap = 16
        level = progress["level"]
        if overrides.get(sid) is True or level == 16 or (
            level is not None and cap is not None and level >= cap
        ):
            auto_excluded.add(sid)
        state[sid] = {"level": level, "full": sid in auto_excluded,
                      "bond15_override": sid in overrides, "bond15_full": overrides.get(sid, False)}
    auto_excluded.difference_update(allow_capped)
    if multi:
        auto_excluded.discard(MASH)  # Still scores zero personally at cap.
    if (required | fixed_own) & auto_excluded:
        raise error("必选从者、羁绊目标或锁定站位包含已达到羁绊上限的从者。")
    excluded.update(auto_excluded)
    eligible = [sid for sid in roster if str(sid) in servant_meta and sid not in excluded and sid not in fixed_own
                and state[sid]["level"] is not None and roster[sid]["unlocked_cap"] is not None
                and (sid in required or not classes or class_group(roster[sid]["class_id"]) in classes)]
    if crowns is not None:
        possible = crowns & (set(eligible) | fixed_own)
        free_limit = min(len(possible), own_count - len((required | fixed_own) - crowns))
        ce_limit = min(ce_limit, own_count + free_limit)
        if len(fixed_equips | required_ce) + len(fixed_costs) > ce_limit:
            raise error("必选礼装超过当前可上场冠位提供的槽位，请调整人数或冠位名单。")
    if not required - fixed_own <= set(eligible):
        raise error("有必选从者不在可用账号名单中，或其羁绊及职阶资料不全。")
    if any(str(ce) not in inventory for ce in required_ce - fixed_equips):
        raise error("必选礼装缺少库存记录。")

    bond15 = scenario.get("bond15", True) is True
    width = 8 if seconds <= 1 else 20 if seconds <= 5 else 32 if seconds <= 15 else 48
    truncated = False
    evaluated = 0
    fixed_rows = {row["index"]: row for row in party}
    parsed_slots = {}

    def party_for(team):
        rows = []
        for index, slot in enumerate(team):
            if slot is None:
                continue
            if index in fixed_rows and slot == fixed[index]:
                rows.append(fixed_rows[index])
                continue
            key = (index, tuple(sorted(slot.items())))
            if key not in parsed_slots:
                partial = [None] * 6
                partial[index] = slot
                parsed_slots[key] = parse(seed | {"slots": partial}, snapshot)[0][0]
            rows.append(parsed_slots[key])
        return rows

    def score_party(rows):
        values = settle(rows, state, base, teapots > 0, bond15)
        for gain in values:
            gain["score"] = 0 if state[gain["id"]]["full"] else gain["theoretical"]
        return values

    def total_bond(values):
        return sum(row["score"] * weights.get(row["id"], 1) for row in values)

    counters = dict(matrix_scores=0, fallback_scores=0)

    def fast_scores(team):
        # Partial teams can have support in either row. Preserve both integer floors.
        cards, members = [], []
        bonus = front = 0
        for i, slot in enumerate(team):
            if not slot:
                continue
            aid = slot.get("support_type", "own") != "own"
            if aid:
                front = 40 if i < 3 else 0
            else:
                sid = slot["id"]
                profile = matrix.get((sid, slot.get("form", 0)))
                if profile is None:
                    return None
                members.append((i, sid, slot, profile))
                bonus += provider_rates[sid]
            for k in ("ce_id", "extra_ce_id"):
                if slot.get(k):
                    card = slot[k], aid
                    if card not in relevant or not slot.get("mlb" if k == "ce_id" else "extra_mlb", True):
                        return None
                    cards.append(card)
        gains = []
        multiplier = 2 if teapots else 1
        for i, sid, slot, profile in members:
            raw = base * (1000 + front + 200 * (i < 3)) // 1000
            rate, flat = bonus + slot.get("event_rate", 0), slot.get("event_flat", 0)
            for card in cards:
                r, f = profile.get(card, (0, 0))
                rate += r
                flat += f
            value = (raw * (1000 + min(rate, 5000)) // 1000 + flat) * multiplier
            gains.append(dict(id=sid, after_position=raw, multiplier=multiplier,
                              theoretical=value, score=0 if state[sid]["full"] else value))
        return gains

    def measure(team):
        nonlocal evaluated
        checkpoint()
        cost = total_cost(team)
        equipped_ids = own_equips(team)
        missing_costs = [equip_meta.get(str(ce), {}).get("cost", 0) for ce in required_ce - equipped_ids]
        free_slot_used = any(slot and slot.get("support_type", "own") == "own" and slot.get("extra_ce_id") for slot in team)
        reserved = sum(missing_costs)
        if crowns is not None:
            occupied = sum(bool(slot and slot.get("extra_ce_id") and slot.get("support_type", "own") == "own")
                           for slot in team)
            free = max(0, min(own_count, len(crowns)) - occupied)
            reserved = sum(sorted(missing_costs, reverse=True)[free:])
        elif grand_battle and not free_slot_used:
            reserved -= max(missing_costs, default=0)
        if cost + reserved > budget:
            return None
        values = fast_scores(team) if plain and not fixed_equips else None
        if values is None:
            values = score_party(party_for(team))
            counters["fallback_scores"] += 1
        else:
            counters["matrix_scores"] += 1
        score = total_bond(values)
        evaluated += 1
        return score, cost, team, values

    def keep(items, lookahead=False):
        nonlocal truncated
        distinct = ranked_distinct(items, width + 1, partial=True)
        truncated |= len(distinct) > width
        if lookahead and len(distinct) > width:
            # Reserve some paths for future affordable members and team-wide sources.
            def potential(row):
                chosen = selected_servants(row[2])
                left = budget - row[1]
                extra = 0
                seats = own_count - len(chosen)
                for price, sid in affordable:
                    if not seats or price > left:
                        break
                    if sid not in chosen:
                        extra += base * (2 if teapots else 1)
                        left -= price
                        seats -= 1
                return row[0] + extra + sum(future[sid] for sid in chosen), -row[1]
            pool = distinct[:width//2] + sorted(items, key=potential, reverse=True)
            selected, seen = [], set()
            for row in pool:
                key = team_signature(row[2], partial=True)
                if key not in seen:
                    selected.append(row)
                    seen.add(key)
                    if len(selected) == width:
                        break
            return selected
        return distinct[:width]

    equip_positions = [(i, "ce_id", "mlb") for i in positions if i not in fixed_costs]
    if filters.get("position_only") is True:
        equip_positions.extend(
            (i, "ce_id", "mlb") for i, slot in enumerate(fixed)
            if i + 1 in locked and slot and slot.get("support_type", "own") == "own" and i not in fixed_costs
        )
    has_extra_wearer = any(slot and slot.get("grand") is True and slot.get("support_type", "own") == "own"
                           for slot in fixed)
    for index, slot in enumerate(fixed):
        if not slot or slot.get("grand") is not True or slot.get("support_type", "own") != "own":
            continue
        if not slot.get("ce_id") and index not in fixed_costs:
            equip_positions.append((index, "ce_id", "mlb"))
        if not slot.get("extra_ce_id"):
            equip_positions.append((index, "extra_ce_id", "extra_mlb"))
    if multi or (grand_battle and not has_extra_wearer):
        equip_positions.extend((index, "extra_ce_id", "extra_mlb") for index in [
            *positions, *(i for i, slot in enumerate(fixed) if slot and slot.get("support_type", "own") == "own")
        ])
    options = sorted(
        ce for key in inventory if key in equip_meta and (ce := int(key)) not in excluded_ce
        and (ce in required_ce or effects.get((ce, True, False)))
    )
    five_percent_by_cost = {}
    other_options = []
    generic_five = {ce for ce in options if unconditional_five_percent(ce, effects)}
    generic_costs = {ce: equip_meta[str(ce)]["cost"] for ce in generic_five}
    projections["generic_costs"] = generic_costs
    for ce in options:
        if ce not in required_ce and ce in generic_five:
            five_percent_by_cost.setdefault(equip_meta[str(ce)]["cost"], []).append(ce)
        else:
            other_options.append(ce)
    support = next(row for row in party if row["support"])
    support_index = support["index"]
    support_keys = [key for key in (("ce_id", "extra_ce_id") if double_support else ("ce_id",))
                    if not fixed[support_index].get(key) and not (reserved_support and key == "ce_id")]
    support_options = sorted({
        ce for (ce, mlb, is_support), entries in effects.items()
        if mlb and is_support and ce not in excluded_support and support_ce_allowed(ce, effects) and (
            support["id"] != 0 or any(
                effect["scope"] == "party" and not effect["wearer_traits"] and not effect["wearer_trait"]
                for effect, _, _ in entries
            )
        )
    } - {fixed[support_index].get("ce_id"), fixed[support_index].get("extra_ce_id")})
    if len(support_options) < len(support_keys):
        raise error("排除和锁定条件下，没有足够的不同助战礼装。")
    original_by_id = {slot["id"]: slot for slot in slots if isinstance(slot, dict)
                      and "id" in slot and slot.get("support_type", "own") == "own"}

    def with_servant(team, index, sid, form):
        original = original_by_id.get(sid, {})
        candidate = list(team)
        candidate[index] = {"id": sid, "form": int(form), "ce_id": 0,
                            "event_rate": original.get("event_rate", 0), "event_flat": original.get("event_flat", 0)}
        return candidate

    def selected_servants(team):
        return {slot["id"] for slot in team if slot and slot.get("support_type", "own") == "own"}

    def forms_for(sid):
        if multi and sid == MASH and sid not in required_forms:
            return tuple(f for f in MASH_FIVE if str(f) in roster_forms[str(sid)])
        return (required_forms[sid],) if sid in required_forms else tuple(map(int, roster[sid]["forms"]))

    # Project each form onto the effects that can actually be selected in this search.
    if ce_limit == len(fixed_costs) + len(fixed_equips):
        options, other_options, five_percent_by_cost = [], [], {}
    if not support_keys:
        support_options = []
    relevant = {(ce, False) for ce in set(options) | fixed_equips}
    relevant.update((ce, True) for ce in support_options)
    relevant.update((fixed[support_index][k], True) for k in ("ce_id", "extra_ce_id") if fixed[support_index].get(k))
    cleared = set(snapshot["cleared"])
    matrix, future = {}, {}
    if "static" not in projections:
        projections["static"] = static.project(relevant, cleared) if static else None
    cached = projections["static"]
    plain = all(e["scope"] == "party" and not e["wearer_traits"] and not e["wearer_trait"]
                for ce, aid in relevant for e, _, _ in effects.get((ce, True, aid), ()))
    summaries = {}
    provider_rates = {}
    # Compare complete unlocked form sets, never treat two forms as separate people.
    classes_by_profile = {}
    form_keys, matching_forms = {}, {}
    optional_seats = count - len(required - fixed_own)
    for sid in sorted(set(eligible) | fixed_own):
        checkpoint()
        groupable = horizon is None and sid not in required and sid not in fixed_own
        profiles = {}
        best_bonus = 0
        for form in forms_for(sid):
            if (sid, form) in projections:
                vector, profile, bonus = projections[sid, form]
                matrix[sid, form] = vector
                if groupable:
                    form_keys[sid, form] = profile
                    profiles.setdefault(profile, form)
                best_bonus = max(best_bonus, bonus)
                continue
            if cached and (sid, form) in cached:
                vector = matrix[sid, form] = cached[sid, form]
                if id(vector) not in summaries:
                    bonus = sum(sorted((base*r//1000 + f for r, f in vector.values()),
                                       reverse=True)[:ce_limit+len(support_keys)])
                    summaries[id(vector)] = frozenset(vector.items()), bonus
                signature, bonus = summaries[id(vector)]
                profile = (servant_cost(sid, form), signature)
                if groupable:
                    form_keys[sid, form] = profile
                    profiles.setdefault(profile, form)
                projections[sid, form] = vector, profile, bonus
                best_bonus = max(best_bonus, bonus)
                continue
            traits = form_traits(servants[sid], form, cleared)
            vector = matrix[sid, form] = {}
            effect_matches = []
            for ce, assisted in relevant:
                rate = flat = 0
                for number, (effect, conditions, partial) in enumerate(effects.get((ce, True, assisted), [])):
                    if assisted and not support["id"] and (effect["scope"] != "party" or effect["wearer_traits"] or effect["wearer_trait"]):
                        continue
                    receives = (any(matches(traits, group, require_all=True) for group in conditions)
                                if conditions else matches(traits, partial, require_all=False))
                    if groupable:
                        # Equal target bonuses alone do not imply equal wearer activation.
                        trigger = effect["wearer_trait"]
                        activates = (not assisted and
                                     matches(traits, effect["wearer_traits"], require_all=False) and
                                     (not trigger or matches(traits, [trigger], require_all=False)))
                        if receives or activates:
                            effect_matches.append((ce, assisted, number, receives, activates))
                    if receives:
                        rate += round(effect["percent"] * 10)
                        flat += effect["flat_points"]
                if rate or flat:
                    vector[ce, assisted] = rate, flat
            signature = frozenset(vector.items()) if plain else tuple(effect_matches)
            profile = (servant_cost(sid, form), signature) if groupable else None
            if groupable:
                form_keys[sid, form] = profile
                profiles.setdefault(profile, form)
            bonus = sum(sorted((base*r//1000 + f for r,f in vector.values()),
                               reverse=True)[:ce_limit+len(support_keys)])
            projections[sid, form] = vector, profile, bonus
            best_bonus = max(best_bonus, bonus)
        provider = 250 if bond15 and (state[sid]["bond15_override"] or (state[sid]["level"] or 0) >= 15) else 0
        if multi and sid == MASH:
            provider += MASH_PASSIVE
        state[sid]["team_rate"] = provider_rates[sid] = provider
        future[sid] = (0 if state[sid]["full"] else best_bonus) + base * own_count * provider // 1000
        if crowns is not None and sid in crowns:
            future[sid] += base * own_count // 5
        if groupable:
            original = original_by_id.get(sid, {})
            key = (frozenset(profiles), provider, state[sid]["full"], crowns is not None and sid in crowns,
                   original.get("event_rate", 0), original.get("event_flat", 0))
            classes_by_profile.setdefault(key, []).append(sid)
            matching_forms[sid] = profiles

    groups = RosterGroups(classes_by_profile.values(), optional_seats, form_keys, matching_forms)
    peers, removed = groups.peers, groups.removed

    def search_forms(sid):
        return tuple(matching_forms[sid].values()) if sid in matching_forms else forms_for(sid)

    eligible = sorted((sid for sid in eligible if sid not in removed), key=lambda sid: (sid not in required, crowns is not None and sid not in crowns, -future[sid]))
    cheapest = sorted((min(servant_cost(sid, f) for f in forms_for(sid)), sid)
                      for sid in eligible if not state[sid]["full"])

    affordable = [(price, member) for price, sid in cheapest
                  for member in peers.get(sid, (sid,))[:groups.size(sid)]]

    def optimistic_bound():
        # Relax shared outfits but keep the crown count consistent with the number
        # of free slots. A unit may appear in both row bounds, never twice in one row.
        mandatory = required | fixed_own
        minimum = {sid: min(servant_cost(sid, f) for f in forms_for(sid)) for sid in mandatory}
        available = budget - sum(fixed_costs.values()) - sum(minimum.values())
        prices = sorted(equip_meta[str(ce)]["cost"] for ce in options)
        seats = positions + [i for i, slot in enumerate(fixed) if slot and i != support_index]
        front_count = sum(i < 3 for i in seats)
        back_count = len(seats) - front_count
        max_crowns = min(len(possible), own_count - len(mandatory - crowns)) if crowns is not None else 0
        sources = sum(sorted((rate for sid, rate in provider_rates.items()
                              for _ in range(groups.size(sid))), reverse=True)[:own_count])
        caps = {}
        for sid in sorted(set(eligible) | fixed_own):
            is_crown = bool(crowns is not None and sid in crowns)
            original = original_by_id.get(sid, {})
            for form in search_forms(sid):
                left = available + minimum.get(sid, 0) - servant_cost(sid, form)
                if left < 0:
                    continue
                paid = 0
                for price in prices:
                    if price > left:
                        break
                    left -= price
                    paid += 1
                profile = matrix[sid, form]
                for front in (True, False):
                    raw = base * (1000 + 200*front + 40*(support_index < 3)) // 1000
                    # Rank each distinct card by its total contribution before rounding.
                    # Ignoring the percentage cap can only overestimate the result.
                    own, aid = [], []
                    for (_, assisted), (rate, flat) in profile.items():
                        (aid if assisted else own).append(max(0, raw*rate + 1000*flat))
                    own.sort(reverse=True)
                    value = raw*(1000 + sources + original.get("event_rate", 0))
                    value += 1000*original.get("event_flat", 0)
                    value += sum(sorted(aid, reverse=True)[:1 + int(double_support) - int(reserved_support)])
                    for nc in range(max_crowns+1):
                        limit = min(ce_limit - len(fixed_costs), paid + (nc if multi else int(grand_battle)))
                        gain = 0 if state[sid]["full"] else (value + sum(own[:limit])) // 1000
                        bucket = caps.setdefault((nc, front, is_crown), {})
                        bucket[sid] = max(bucket.get(sid, 0), gain)

        bound = 0
        for nc in range(max_crowns+1):
            peaks = {key: sorted((gain for sid, gain in bucket.items() for _ in range(groups.size(sid))),
                                 reverse=True)[:own_count] for key, bucket in caps.items() if key[0] == nc}
            for nf in range(max(0, nc-back_count), min(nc, front_count)+1):
                total = 0
                for front, n, slots in ((True, nf, front_count), (False, nc-nf, back_count)):
                    total += sum(peaks.get((nc, front, True), [])[:n])
                    total += sum(peaks.get((nc, front, False), [])[:slots-n])
                bound = max(bound, total)
        if multi and plain:
            # Limit each scoring servant to one row. For every crown count,
            # maximize the back-row base and front increments separately.
            unique_bound = 0
            for nc in range(max_crowns+1):
                base_sum = 0
                extras = []
                for crown, seats_needed in ((True, nc), (False, own_count-nc)):
                    back = caps.get((nc, False, crown), {})
                    front = caps.get((nc, True, crown), {})
                    pool = [sid for sid in back for _ in range(groups.size(sid))]
                    base_sum += sum(sorted((back[s] for s in pool), reverse=True)[:seats_needed])
                    extras.extend(sorted((front[s]-back[s] for s in pool), reverse=True)[:seats_needed])
                unique_bound = max(unique_bound, base_sum + sum(sorted(extras, reverse=True)[:front_count]))
            bound = min(bound, unique_bound)
            # A full bond provider costs a scoring seat. Bound each possible
            # count separately, retaining non-full providers (including Mash).
            live = [rate for sid,rate in provider_rates.items() if not state[sid]["full"]
                    for _ in range(groups.size(sid))]
            dead = sorted((rate for sid,rate in provider_rates.items() if state[sid]["full"]
                           for _ in range(groups.size(sid))), reverse=True)
            capacity_bound = 0
            for lost in range(min(own_count,len(dead))+1):
                count = own_count-lost
                rate = sum(dead[:lost])+sum(sorted(live,reverse=True)[:count])
                peaks = []
                for sid in set(eligible) | fixed_own:
                    if state[sid]["full"]:
                        continue
                    raw = base * (1200 + 40*(support_index < 3)) // 1000
                    original = original_by_id.get(sid,{})
                    basic = raw*(1000+rate+original.get("event_rate",0))+1000*original.get("event_flat",0)
                    peak = max((basic+sum(max(0,raw*r+1000*f) for r,f in matrix[sid,form].values()))//1000
                               for form in search_forms(sid))
                    peaks.extend([peak]*groups.size(sid))
                capacity_bound = max(capacity_bound,sum(sorted(peaks,reverse=True)[:count]))
            bound = min(bound,capacity_bound)
        return (2 if teapots else 1) * bound

    def equip_choice(team, index, ce_key, mlb_key, ce):
        candidate = list(team)
        candidate[index] = team[index] | {ce_key: ce, mlb_key: bool(ce)}
        if ce_key == "extra_ce_id" and ce:
            candidate[index]["grand"] = True
        return candidate

    def extra_available(team, index, ce_key):
        if crowns is not None:
            return ce_key != "extra_ce_id" or team[index]["id"] in crowns
        return ce_key != "extra_ce_id" or not any(
            i != index and slot and slot.get("support_type", "own") == "own" and slot.get("grand") is True
            for i, slot in enumerate(team)
        )

    party_wide = {
        (ce, support_side)
        for (ce, mlb, support_side), entries in effects.items()
        if mlb and entries and all(
            effect["scope"] == "party" and not effect["wearer_traits"] and not effect["wearer_trait"]
            for effect, _, _ in entries
        )
    }
    if any(effects.get((ce, True, False)) and (ce, False) not in party_wide for ce in set(options) | fixed_equips):
        raise error("自出礼装数据中存在不支持的羁绊效果，无法按队伍礼装集合求解。")
    support_chains = unconditional_chains(support_options, dict.fromkeys(support_options, 0), effects, True)
    support_combos = tuple(
        combo for combo in combinations_with_chains(support_options, support_chains, len(support_keys))
        if len(combo) == len(support_keys)
    )

    def support_sets(team):
        for cards in support_combos:
            candidate = team
            for key, ce in zip(support_keys, cards):
                candidate = equip_choice(candidate, support_index, key, "mlb", ce)
            yield candidate

    def assign_own_set(team, cards):
        positions_for_cards = [(i, key, mlb_key) for i, key, mlb_key in equip_positions
                               if i != support_index and team[i] and not team[i].get(key)
                               and extra_available(team, i, key)]
        paid = [entry for entry in positions_for_cards if entry[1] == "ce_id"]
        extras = list(dict.fromkeys(entry for entry in positions_for_cards if entry[1] == "extra_ce_id"))
        if not multi:
            extras = extras[:1]
        if len(cards) > len(paid) + len(extras):
            return None
        # Party-wide effects allow the most expensive cards to occupy the free slots.
        ordered = sorted(cards)
        candidate = team
        if crowns is not None:
            designated = next((i for i, s in enumerate(team) if s and i != support_index and s.get("extra_ce_id")), None)
            if single_crown and designated is None:
                designated = extras[0][0] if extras else None
            candidate = [slot | {"grand": (i == designated if single_crown else slot["id"] in crowns)} if slot and i != support_index else slot
                         for i, slot in enumerate(team)]
        for entry in extras:
            if not ordered or (not grand_battle and len(ordered) <= len(paid)):
                break
            ce = max(ordered, key=lambda card: (equip_meta[str(card)]["cost"], card)) if grand_battle else ordered[-1]
            ordered.remove(ce)
            candidate = equip_choice(candidate, *entry, ce)
        for entry, ce in zip(paid, ordered):
            candidate = equip_choice(candidate, *entry, ce)
        return candidate

    def next_set_cards(team, last):
        used = own_equips(team)
        if len(used) + len(fixed_costs) >= ce_limit:
            return []
        next_five = (next((ce for ce in cards if ce not in used), 0) for cards in five_percent_by_cost.values())
        return sorted(ce for ce in [*other_options, *next_five] if ce > last and ce not in used)

    def team_signature(team, *, partial=False):
        own_cards, support_cards, lineup = [], [], []
        for index, slot in enumerate(team):
            if not slot:
                continue
            support_type = slot.get("support_type", "own")
            for key in ("ce_id", "extra_ce_id"):
                ce = slot.get(key)
                if not ce:
                    continue
                if support_type != "own":
                    # Both support cards have the same wearer and neither costs COST.
                    support_cards.append(ce)
                else:
                    own_cards.append((1, equip_meta[str(ce)]["cost"]) if ce in generic_five and not partial else (0, ce))
            # Keep partial rosters in exact slots so downstream legal placements match.
            # Complete rosters can change order within a row unless a position is pinned.
            position = (0, index) if partial or index + 1 in locked or index in fixed_costs or support_type != "own" else (
                1, int(index >= 3)
            )
            lineup.append((position, slot["id"], slot.get("form", 0), support_type))
        return tuple(sorted(lineup)), tuple(sorted(own_cards)), tuple(sorted(support_cards))

    def equivalence_key(slots, gains):
        # Compare roles under the equipped cards, not the entire inventory.
        _, own, aid = _display_key(slots, generic_costs)
        scores = {g["id"]: g["score"] for g in gains}
        roles = []
        for slot in slots:
            if not slot:
                continue
            sid = slot["id"]
            kind = slot.get("support_type", "own")
            if kind != "own" or sid in required or sid in fixed_own:
                roles.append((kind, sid, slot.get("form", 0)))
            else:
                original = original_by_id.get(sid, {})
                roles.append(("swap", scores[sid], provider_rates[sid], state[sid]["full"],
                              crowns is not None and sid in crowns, original.get("event_rate", 0),
                              original.get("event_flat", 0)))
        return own, aid, tuple(sorted(roles)), sum(scores.values())

    def ranked_distinct(rows, limit, *, partial=False, display=False):
        distinct = []
        seen = set()
        for row in sorted(rows, key=lambda row: (-row[0], row[1])):
            key = _display_key(row[2], generic_costs) if display else team_signature(row[2], partial=partial)
            if display and projections["merge"]:
                equivalent = equivalence_key(row[2], row[3])
                if equivalent in seen:
                    continue
                seen.add(equivalent)
            if key in seen:
                continue
            seen.add(key)
            distinct.append(row)
            if len(distinct) == limit:
                break
        return distinct

    def final_rows(rows):
        feasible = (row for row in rows if selected_servants(row[2]) and
                    required <= selected_servants(row[2]) and required_ce <= own_equips(row[2]))
        pool = ranked_distinct(feasible, 1000 if diverse else 5, display=horizon is None)
        teams = [{"score": score, "cost": cost, "support_cost": 0, "slots": team, "per_run": values}
                 for score, cost, team, values in pool]
        return _pick_teams(teams, filters)

    def substitute(team, index, sid):
        slot = team[index]
        return slot | {"id": sid, "form": groups.translate(slot["id"], slot.get("form", 0), sid)}

    def expand(row):
        # First try disjoint blocks for diversity, then fill gaps with combinations.
        # Never enumerate the full Cartesian product of several large classes.
        team = row["slots"]
        by_group = {}
        for index in positions:
            slot = team[index]
            if slot and slot["id"] in peers:
                group = peers[slot["id"]]
                by_group.setdefault(group[0], []).append(index)
        choices = []
        limit = 64 if diverse and changes else 5
        for indices in by_group.values():
            ids = [team[i]["id"] for i in indices]
            group = peers[ids[0]]
            if len(group) == len(ids):
                continue
            ordered = ids + [sid for sid in group if sid not in ids]
            n = len(ids)
            blocks = [tuple(ordered[start:start+n]) for start in range(0, min(len(group)-n+1, 5*n), n)]
            # Mix columns across disjoint blocks instead of always keeping their
            # first n-1 members. E.g. ABC / DEF / GHI also yields ADG and BEH.
            mixed = [tuple(blocks[(i + shift) % len(blocks)][(i + offset) % n] for i in range(n))
                     for shift in range(len(blocks)) for offset in range(n)]
            sets = list(dict.fromkeys([*blocks, *mixed, *islice(combinations(ordered, n), limit)]))
            choices.append((indices, sets))
        if not choices:
            return
        options = [sets for _, sets in choices]
        rotations = (tuple(sets[k % len(sets)] for sets in options) for k in range(1, max(map(len, options))))
        for assignment in [*rotations, *islice(product(*options), 1, limit)]:
            variant = team.copy()
            for (indices, _), ids in zip(choices, assignment):
                for index, sid in zip(indices, ids):
                    if sid != team[index]["id"]:
                        variant[index] = substitute(team, index, sid)
            yield variant

    def expand_finalists(teams):
        rows = [(r["score"], r["cost"], r["slots"], r["per_run"]) for r in teams]
        seen = {team_signature(row[2]) for row in rows}
        for result in teams:
            for variant in expand(result):
                signature = team_signature(variant)
                if signature in seen:
                    continue
                seen.add(signature)
                checked = measure(variant)
                if checked and checked[:2] == (result["score"], result["cost"]):
                    rows.append(checked)
        return final_rows(rows)

    can_use_knapsack = not weights and (not fixed_own or filters.get("position_only") is True)
    checkpoint("背包求解")
    prepared = perf_counter()
    search_time = max(0, deadline - prepared)
    fast = seconds <= 1
    # Small class-restricted rosters can often finish exhaustive DP outright.
    compact = len(eligible) <= 40 and not diverse
    dp_fraction = .65 if compact else (.40 if multi and not fast else (.57 if fast else .48))
    dp_end = prepared + search_time * dp_fraction
    prior = []
    for lineup in projections["history"]:
        aid = lineup[support_index]
        if not aid or aid.get("support_type", "own") == "own":
            continue
        members = selected_servants(lineup)
        if members & excluded or not members <= (set(eligible) | fixed_own | removed):
            continue
        checked = measure(lineup)
        if checked:
            prior.append(checked)
    pruning = {"branches": 0, "compressed": len(removed), "portfolios": 0, "inactive": 0, "dominated": 0, "bounded": 0, "inactive_ids": []}
    pruning.update(portfolio_hits=0, local_before=0, local_after=0, groups=len(eligible), cached_forms=len(cached or ()))
    knapsack, verified = ([], False) if not can_use_knapsack else solve_knapsack(
        positions=positions,
        fixed=fixed, support_index=support_index, support_keys=support_keys, support_options=support_options,
        own_options=options, required=required, required_ce=required_ce, own_count=own_count,
        ce_limit=ce_limit, budget=budget, eligible=eligible, state=state,
        base=base, bond15=bond15, teapots=teapots,
        effects=effects, equip_meta=equip_meta, servant_cost=servant_cost, measure=measure,
        matrix=matrix, deadline=dp_end, diverse=diverse, original_by_id=original_by_id, forms_for=search_forms,
        roster_groups=groups, portfolio_cache=projections.setdefault("outfits", {}),
        local_merge=horizon is None and not diverse,
        shared_search=projections.setdefault("seeds", {}),
        rank_pool=ranked_distinct if projections["merge"] and not diverse else None,
        fixed_costs=fixed_costs, assign_own_set=assign_own_set,
        stats=pruning, free_extra=grand_battle, crowns=crowns, free_cap=1 if single_crown else own_count, signature_for=team_signature,
    )
    pruning["history_hits"] = len(prior)
    knapsack.extend(prior)
    checkpoint("束搜索与换人优化")
    packed = perf_counter()
    beam_end = prepared + search_time * (.80 if fast else .68)
    roster_end = prepared + search_time * (.65 if fast else .55)
    support_end = prepared + search_time * (.69 if fast else .59)
    core = list(dict.fromkeys(
        [s for s in eligible if s in required or provider_rates[s] or (crowns and s in crowns)]
        + eligible[:32] + [s for _, s in cheapest[:16]]
    ))
    if verified:
        beam = []
    else:
        other_options = [ce for ce in other_options if ce not in pruning["inactive_ids"]]
        flexible = [(i, slot["id"]) for i, slot in enumerate(fixed) if slot and
                    slot.get("support_type", "own") == "own" and filters.get("position_only") is True]
        baseline = list(fixed)
        for i, sid in flexible:
            baseline[i] = fixed[i] | {"form": min(forms_for(sid), key=lambda form: servant_cost(sid, form))}
        start = measure(baseline)
        beam = [start] if start else []
        for i, sid in flexible:
            expanded = []
            for current in beam:
                for form in forms_for(sid):
                    team = list(current[2])
                    team[i] = team[i] | {"form": form}
                    row = current if team[i] == current[2][i] else measure(team)
                    if row:
                        expanded.append(row)
            beam = keep(expanded)
        servant_beams = []
        for step, index in enumerate(positions):
            remaining = len(positions) - step - 1
            expanded = []
            for row in beam:
                _, _, team, _ = row
                selected = {slot["id"] for slot in team if slot and slot.get("support_type", "own") == "own"}
                missing = required - selected
                if not missing and not any(i in fixed_costs for i in positions[step:]) and selected:
                    servant_beams.append(row)
                if expanded and perf_counter() >= roster_end:
                    break
                candidates = sorted(missing) if len(missing) > remaining else eligible
                if candidates is eligible and (fast or perf_counter() >= prepared + search_time * .47):
                    # Expand the core while the roster stage has time remaining.
                    candidates = core if fast or perf_counter() >= roster_end-.04 else list(dict.fromkeys(core + eligible[:64]))
                for sid in groups.available(candidates, selected):
                    for form in search_forms(sid):
                        row = measure(with_servant(team, index, sid, form))
                        if row:
                            expanded.append(row)
            beam = keep(expanded, lookahead=True)
        servant_beams.extend(beam)
        viable = [row for row in servant_beams
                  if selected_servants(row[2]) and required <= selected_servants(row[2])
                  and assign_own_set(row[2], required_ce - own_equips(row[2])) is not None]
        initial_sets = {}
        for current in keep(viable):
            for supported_team in support_sets(current[2]):
                if initial_sets and perf_counter() >= support_end:
                    break
                required_set = required_ce - own_equips(supported_team)
                team = assign_own_set(supported_team, required_set)
                row = measure(team) if team else None
                if row:
                    initial_sets[team_signature(team, partial=True)] = (row, supported_team, required_set, 0)
        active_sets = list(initial_sets.values())
        beam = []
        while active_sets:
            states = {team_signature(node[0][2], partial=True): node for node in active_sets}
            best_rows = keep([node[0] for node in active_sets])
            beam = ranked_distinct([*beam, *best_rows], 32)
            next_sets = []
            for row in best_rows:
                _, supported_team, cards, last = states[team_signature(row[2], partial=True)]
                if perf_counter() >= beam_end:
                    break
                for ce in next_set_cards(row[2], last):
                    candidate_set = cards | {ce}
                    team = assign_own_set(supported_team, candidate_set)
                    candidate = measure(team) if team else None
                    if candidate:
                        next_sets.append((candidate, supported_team, candidate_set, ce))
            active_sets = next_sets
        if truncated and filters.get("verify") is True and start is not None and not can_use_knapsack:
            # Keep a good incumbent from the quick pass. Walk every remaining
            # branch unless the work budget runs out, including cheaper small teams.
            best = [row for row in beam if required_ce <= own_equips(row[2]) and required <= selected_servants(row[2])]
            attempts = 0
            limit = 120_000

            class BudgetExceeded(Exception):
                pass

            def check(candidate):
                nonlocal attempts
                attempts += 1
                if attempts > limit or perf_counter() >= beam_end:
                    raise BudgetExceeded
                return measure(candidate)

            def equip_all(roster, cards, last):
                team = assign_own_set(roster, cards)
                row = check(team) if team else None
                if row is None:
                    return
                best.append(row)
                if len(best) > 64:
                    best[:] = ranked_distinct(best, 32)
                for ce in next_set_cards(team, last):
                    equip_all(roster, cards | {ce}, ce)

            def select_all(row, step):
                team = row[2]
                selected = selected_servants(team)
                missing = required - selected
                if not missing and selected and not any(i in fixed_costs for i in positions[step:]):
                    for roster in support_sets(team):
                        equip_all(roster, required_ce - own_equips(roster), 0)
                if step == len(positions):
                    return
                index = positions[step]
                remaining = len(positions) - step - 1
                candidates = sorted(missing) if len(missing) > remaining else eligible
                for sid in groups.available(candidates, selected):
                    for form in search_forms(sid):
                        result = check(with_servant(team, index, sid, form))
                        if result:
                            select_all(result, step + 1)

            def select_locked(row, step):
                if step == len(flexible):
                    select_all(row, 0)
                    return
                i, sid = flexible[step]
                for form in forms_for(sid):
                    team = list(row[2])
                    team[i] = team[i] | {"form": form}
                    next_row = row if team[i] == row[2][i] else check(team)
                    if next_row:
                        select_locked(next_row, step + 1)

            try:
                select_locked(start, 0)
            except BudgetExceeded:
                pass
            else:
                truncated = False
            beam = best

    def member_swaps(current, until, banned=frozenset()):
        # Re-evaluate cheap single-member swaps under the actual chosen cards.
        # A changed number of providers affects every other member too.
        chosen = selected_servants(current[2])
        cards = [(slot[key], i == support_index) for i, slot in enumerate(current[2]) if slot
                 for key in ("ce_id", "extra_ce_id") if slot.get(key)]
        gains = {gain["id"]: gain for gain in current[3]}
        sources = sum(provider_rates[sid] for sid in chosen)
        for i in positions:
            slot = current[2][i]
            if not slot or slot["id"] in required or perf_counter() >= until:
                continue
            old = slot["id"]
            if banned and old not in banned:
                continue
            remaining_cost = current[1] - servant_cost(old, slot["form"])
            swaps = []
            for sid in groups.available(eligible, (chosen - {old}) | banned):
                original = original_by_id.get(sid, {})
                for form in search_forms(sid):
                    cost = remaining_cost + servant_cost(sid, form)
                    if crowns is None and cost > budget:
                        continue
                    count = sources - provider_rates[old] + provider_rates[sid]
                    rate = original.get("event_rate", 0) + count
                    flat = original.get("event_flat", 0)
                    profile = matrix[sid, form]
                    for key in cards:
                        r, f = profile.get(key, (0, 0))
                        rate += r
                        flat += f
                    gain = gains[old]
                    value = 0 if state[sid]["full"] else (
                        gain["after_position"] * (1000 + min(5000, rate)) // 1000 + flat
                    ) * gain["multiplier"]
                    swaps.append((count, -value, cost, sid, form))
            # Other members' contributions are constant within a provider count.
            for count in sorted({item[0] for item in swaps}):
                for _, _, _, sid, form in sorted(x for x in swaps if x[0] == count)[:5]:
                    team = with_servant(current[2], i, sid, form)
                    if crowns is not None:
                        bare = [entry if not entry or j == support_index else
                                {k: v for k, v in entry.items() if k not in ("ce_id", "extra_ce_id", "grand")}
                                for j, entry in enumerate(team)]
                        team = assign_own_set(bare, own_equips(current[2]))
                        if team is None:
                            continue
                    else:
                        team[i].update({k: slot[k] for k in ("ce_id", "mlb", "grand", "extra_ce_id", "extra_mlb") if k in slot})
                    row = measure(team)
                    if row:
                        yield row

    # Re-optimize the cards around promising lineups, including free-slot moves.
    if not verified and not fixed_equips and not has_extra_wearer:
        local_end = prepared + search_time * (.90 if fast else .78)
        # Spend local search on different card portfolios before near-identical lineups.
        seeds = {}
        for row in ranked_distinct([*beam, *knapsack], 50):
            seeds.setdefault(team_signature(row[2])[1:], row)
        for initial in list(seeds.values())[:12]:
            if perf_counter() >= local_end:
                break
            current = initial
            while perf_counter() < local_end:
                stripped = [slot if not slot or i == support_index else
                            {k: v for k, v in slot.items() if k not in ("ce_id", "extra_ce_id", "grand")}
                            for i, slot in enumerate(current[2])]
                owned = own_equips(current[2])
                neighbors = [current]
                for remove in [None, *sorted(owned - required_ce)]:
                    rest = owned - {remove}
                    if len(rest) + len(fixed_costs) >= ce_limit:
                        continue
                    for ce in options:
                        if ce in owned:
                            continue
                        team = assign_own_set(stripped, rest | {ce})
                        row = measure(team) if team else None
                        if row:
                            neighbors.append(row)
                for key in support_keys:
                    for ce in support_options:
                        if ce in (current[2][support_index].get("ce_id"), current[2][support_index].get("extra_ce_id")):
                            continue
                        row = measure(equip_choice(current[2], support_index, key, "mlb", ce))
                        if row:
                            neighbors.append(row)
                neighbors.extend(member_swaps(current, local_end))
                top = ranked_distinct(neighbors, 8)
                beam.extend(top)
                if top[0] is current:
                    break
                current = top[0]
    candidates = [*beam, *knapsack]
    if warm:
        for finalist in warm["results"]:
            checked = measure(finalist["slots"])
            if checked:
                candidates.append(checked)
        evaluated += warm["evaluated"]
        for name in ("branches", "portfolios", "bounded", "dominated", "portfolio_hits", "local_before", "local_after"):
            pruning[name] += warm["pruning"][name]
    if weights:
        # The beam fills seats in order. Recheck both rows before merging permutations.
        for _, _, team, _ in ranked_distinct(candidates, 24):
            movable = [i for i in positions if team[i] and i not in fixed_costs and i+1 not in locked]
            for i in movable:
                for j in movable:
                    if i < 3 <= j and (team[i]["id"] in weights or team[j]["id"] in weights):
                        moved = team.copy()
                        moved[i], moved[j] = team[j], team[i]
                        trial = measure(moved)
                        if trial:
                            candidates.append(trial)
    results = final_rows(candidates)
    if diverse and results and len(results) < 5 and changes > 0 and not fixed_equips:
        # Build multiple swaps even if the intermediate roster is too similar.
        until = prepared + search_time * .9
        current = ranked_distinct(candidates, 1)[0]
        banned = set().union(*(selected_servants(item["slots"]) for item in results))
        while perf_counter() < until and len(results) < 5:
            variants = list(member_swaps(current, until, banned))
            if not variants:
                break
            current = min(variants, key=lambda row: (-row[0], row[1]))
            candidates.extend(variants)
            results = final_rows(candidates)
            for item in results:
                banned.update(selected_servants(item["slots"]))
    beamed = perf_counter()
    upper = None
    exact_status = "optimal" if verified else "unresolved"
    used_exact = False
    relaxed = optimistic_bound() if not weights and not verified and not fixed_equips and results else None
    if projections["merge"] and relaxed is not None and relaxed == results[0]["score"] and len(results) == 5:
        verified = True
        exact_status = "optimal"
    if not verified and deadline - perf_counter() > .15 and seconds > 1 and all(w >= 0 for w in weights.values()):
        incumbent = ((results[0]["score"], results[0]["cost"], results[0]["slots"], results[0]["per_run"])
                     if results else None)
        checkpoint("构建精确模型")
        used_exact = True
        winner, upper, exact_status = solve_exact(weights=weights,
            fixed=fixed, positions=positions, fixed_costs=fixed_costs, support_index=support_index,
            support_keys=support_keys, support_options=support_options, own_options=options,
            required=required, required_ce=required_ce, own_count=own_count, ce_limit=ce_limit,
            budget=budget, eligible=eligible, state=state,
            effects=effects, equip_meta=equip_meta, servant_cost=servant_cost, forms_for=search_forms, roster_groups=groups,
            original_by_id=original_by_id, base=base, bond15=bond15, teapots=teapots,
            free_extra=grand_battle, crowns=crowns, free_cap=1 if single_crown else own_count, assign_own_set=assign_own_set, measure=measure, incumbent=incumbent,
            matrix=matrix, deadline=deadline,
        )
        if winner is not None:
            results = final_rows([*candidates, winner])
    best = results[0]["score"] if results else None
    if best is not None and exact_status != "optimal" and not fixed_equips and not weights:
        if relaxed is None:
            relaxed = optimistic_bound()
        if relaxed >= best:
            upper = min(upper, relaxed) if upper is not None else relaxed
            if upper == best:
                exact_status = "optimal"
    if exact_status == "optimal":
        upper = best
        if best is None:
            exact_status = "infeasible"
    if best is not None and upper is not None and exact_status == "unresolved":
        exact_status = "bounded"
    if best is not None and (exact_status == "infeasible" or upper is not None and upper < best):
        upper, exact_status = None, "unresolved"
    if horizon:
        # Only the long planner requests this wider pool. Preserve single-run
        # finalists, then add candidates selected for their remaining capacity.
        units, capacity = horizon
        seen = {team_signature(t["slots"]) for t in results}
        def projected(row):
            return sum(min(capacity.get(g["id"], 0), g["theoretical"] * units) for g in row[3])
        shortlist = sorted((r for r in candidates if required <= selected_servants(r[2])
                            and required_ce <= own_equips(r[2]) and r[3]),
                           key=lambda r: (-projected(r), r[1]))
        for score, cost, team, values in shortlist:
            key = team_signature(team)
            if key not in seen:
                results.append(dict(score=score, cost=cost, support_cost=0, slots=team, per_run=values))
                seen.add(key)
                if len(results) >= 10:
                    break
    if peers and results and not projections["merge"]:
        results = expand_finalists(results)
    checkpoint("整理推荐结果")
    cross = []
    if horizon is None and len(projections["support_positions"]) == 2 and results and own_count == 5:
        target = next(i for i in projections["support_positions"] if i != support_index)
        swaps = []
        for finalist in results:
            team = finalist["slots"]
            if not all(team):
                continue
            # Move exactly one member across rows. A second swap within the
            # destination row puts support in its canonical position.
            for i in positions:
                if (i < 3) == (support_index < 3) or i in fixed_costs or i+1 in locked:
                    continue
                moved = team.copy()
                moved[support_index], moved[i] = moved[i], moved[support_index]
                moved[i], moved[target] = moved[target], moved[i]
                row = measure(moved)
                if row and row[0] > results[0]["score"]:
                    swaps.append(row)
        cross = final_rows(swaps)
        projections["cross"].extend(cross)
    solved = perf_counter()
    def replacements(team, chosen, index, scores, team_cost):
        slot = team[index]
        sid = slot["id"]
        if sid not in matching_forms:
            return []
        # Compression must work with all outfits. A displayed substitute
        # only has to preserve this particular party, including wearer effects.
        def role(member):
            original = original_by_id.get(member, {})
            return (provider_rates[member], state[member]["full"], crowns is not None and member in crowns,
                    original.get("event_rate", 0), original.get("event_flat", 0))

        cost = servant_cost(sid, slot.get("form", 0))
        target = role(sid)
        matches_found = []
        verified_profiles = {}
        for other, profiles in matching_forms.items():
            if other in chosen or role(other) != target:
                continue
            for (price, signature), form in profiles.items():
                if team_cost + price - cost > budget:
                    continue
                checkpoint()
                if signature not in verified_profiles:
                    trial = team.copy()
                    trial[index] = slot | {"id": other, "form": form}
                    gains = score_party(party_for(trial))
                    verified_profiles[signature] = all(
                        g["score"] == scores[sid if g["id"] == other else g["id"]] for g in gains)
                if verified_profiles[signature]:
                    matches_found.append(dict(id=other, form=form, cost=team_cost+price-cost))
                    break
        return sorted(matches_found, key=lambda item: (item["cost"], item["id"]))

    for result in results + cross:
        team = result["slots"]
        rows = party_for(team)
        detailed = score_party(rows)
        if total_bond(detailed) != result["score"]:
            raise error("快速评分与理论结算不一致，请检查礼装及灵基。")
        result["per_run"] = detailed
        describe_equips(result, rows, score_party, effects, grand_battle)
        if projections["merge"]:
            projections.setdefault("roles", {})[id(result)] = equivalence_key(team, result["per_run"])
        def attach(result=result, team=team, rows=rows):
            chosen = selected_servants(team)
            scores = {g["id"]: g["score"] for g in result["per_run"]}
            indices = {row["id"]: row["index"] for row in rows if not row["support"]}
            for gain in result["per_run"]:
                options_for_slot = replacements(team, chosen, indices[gain["id"]], scores, result["cost"])
                gain["replacements"] = options_for_slot
                gain["replaceable"] = bool(options_for_slot)
        if projections["show_swaps"]:
            if projections["deferred"] is None:
                attach()
            else:
                projections["deferred"][id(result)] = attach
        own_traits = {row["id"]: sorted(row["traits"]) for row in rows if not row["support"]}
        for gain in result["per_run"]:
            gain["traits"] = own_traits[gain["id"]]
    pruning.update(counters)
    timing = {name: round(1000*(end-begin)) + (warm["timing"][name] if warm else 0)
              for name, begin, end in (("prepare", started, prepared), ("dp", prepared, packed),
                                       ("beam", packed, beamed), ("exact", beamed, solved),
                                       ("total", started, perf_counter()))}
    return {"results": results, "evaluated": evaluated, "truncated": exact_status != "optimal",
            "method": "knapsack" if verified else "exact" if used_exact else "hybrid",
            "proof": {"status": exact_status, "upper_bound": upper,
                      "absolute_gap": upper - best if upper is not None and best is not None else None},
            "pruning": pruning,
            "timing": timing,
            "objective": "单场理论总羁绊（已满从者计零）"}


def describe_equips(result, rows, score_party, effects, grand_battle):
    team = result["slots"]
    report = []
    for wearer in rows:
        index = wearer["index"]
        slot = team[index]
        for ce_key, mlb_key, extra in (("ce_id", "mlb", False), ("extra_ce_id", "extra_mlb", True)):
            ce = slot.get(ce_key)
            if not ce:
                continue
            conditions = [[sorted(group) for group in groups] or [[trait] for trait in sorted(partial)]
                          for effect, groups, partial in wearer["effects"] if effect["extra"] == extra]
            without = [row if row is not wearer else row | {
                "effects": [entry for entry in row["effects"] if entry[0]["extra"] != extra]
            } for row in rows]
            baseline = {row["id"]: row["score"] for row in score_party(without)}
            targets = [{
                "name": row["name"], "points": (row["score"]) - baseline[row["id"]],
            } for row in result["per_run"] if any(
                effect.get("position") == index and effect.get("extra") == extra and effect.get("ce_id") == ce
                for effect in row["effects"]
            )]
            report.append({
                "id": ce, "wearer": wearer["name"], "support": wearer["support"], "mlb": True,
                "points": sum(target["points"] for target in targets), "targets": targets, "conditions": conditions,
                "generic_five": not wearer["support"] and unconditional_five_percent(ce, effects),
                "free_extra": grand_battle and extra and not wearer["support"],
            })
    result["equips"] = report
