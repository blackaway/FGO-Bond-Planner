"""Certified optimization of the whole team and both CE inventories."""

from bond_jobs import checkpoint, solve_model
from collections import defaultdict
from time import perf_counter
from math import floor
import os


from bond_knapsack import unconditional_chains


def solve_exact(*, fixed, positions, fixed_costs, support_index, support_keys, support_options, own_options,
                required, required_ce, own_count, ce_limit, budget, eligible, state,
                effects, equip_meta, servant_cost, forms_for, original_by_id, base, bond15, teapots,
                free_extra, crowns, assign_own_set, measure, incumbent, matrix, deadline, roster_groups, free_cap=5, weights=None):
    try:
        from ortools.sat.python import cp_model
    except ImportError:
        return None, None, "unavailable"

    card_keys = [(ce, False) for ce in own_options] + [(ce, True) for ce in support_options]
    support = fixed[support_index]
    locked_support = [(support[key], True) for key in ("ce_id", "extra_ce_id") if support.get(key)]
    card_keys.extend(locked_support)
    for key in card_keys:
        ce, assisted = key
        for effect, groups, partial in effects.get((ce, True, assisted), ()):
            conditional = effect["scope"] != "party" or effect["wearer_traits"] or effect["wearer_trait"]
            if conditional:
                if assisted and support["id"] == 0:
                    continue
                return None, None, "unsupported"

    forced = {slot["id"]: (index, slot) for index, slot in enumerate(fixed) if slot and index != support_index}
    if any(slot.get("ce_id") or slot.get("extra_ce_id") or slot.get("grand") for _, slot in forced.values()):
        return None, None, "unsupported"
    groups = {front: [i for i in positions if (i < 3) is front] for front in (True, False)}
    slots_reserved = {front: sum(i in fixed_costs for i in indices) for front, indices in groups.items()}
    mandatory = required | forced.keys()
    fixed_cost = sum(fixed_costs.values())
    model = cp_model.CpModel()
    cards = {key: model.new_bool_var(f"ce_{key[0]}_{int(key[1])}") for key in card_keys}
    for key in locked_support:
        model.add(cards[key] == 1)
    model.add(sum(var for (_, assisted), var in cards.items() if assisted) == len(support_keys) + len(locked_support))

    own = {ce: cards[(ce, False)] for ce in own_options}
    for ce in required_ce:
        model.add(own[ce] == 1)
    own_costs = {ce: equip_meta[str(ce)]["cost"] for ce in own}
    for options, costs_by_card, assisted in (
        (set(own) - required_ce, own_costs, False),
        (support_options, dict.fromkeys(support_options, 0), True),
    ):
        for chain in unconditional_chains(options, costs_by_card, effects, assisted):
            for first, second in zip(chain, chain[1:]):
                model.add(cards[(first, assisted)] >= cards[(second, assisted)])

    can_add_extra = free_extra
    free = {ce: model.new_bool_var(f"free_{ce}") for ce in own} if can_add_extra else {}
    for ce, flag in free.items():
        model.add(flag <= own[ce])
    num_cards = sum(own.values())
    model.add(num_cards + len(fixed_costs) <= ce_limit)

    variants = {}
    capacities = {}
    placement = defaultdict(list)
    scores = defaultdict(list)
    providers = []
    costs = []
    support_rate = 40 if support_index < 3 else 0
    for sid in sorted(set(eligible) | forced.keys()):
        progress = state[sid]
        provider = progress["team_rate"]
        checkpoint()
        if perf_counter() >= deadline:
            return None, None, "unresolved"
        occupied = forced.get(sid)
        original = occupied[1] if occupied else original_by_id.get(sid, {})
        event_rate, event_flat = original.get("event_rate", 0), original.get("event_flat", 0)
        # Keep the cheapest representative of a servant/form with identical scored effects.
        profiles = {}
        for form in forms_for(sid):
            vector = matrix[sid, form]
            rates = [vector.get(key, (0, 0))[0] for key in card_keys]
            flats = [vector.get(key, (0, 0))[1] for key in card_keys]
            profile = tuple(rates), tuple(flats)
            cost = servant_cost(sid, form)
            if profile not in profiles or cost < profiles[profile][0]:
                profiles[profile] = cost, form
        per_servant = []
        capacity = roster_groups.size(sid)
        for (rates, flats), (price, form) in profiles.items():
            for front in ((occupied[0] < 3,) if occupied else (True, False)):
                if not occupied and not groups[front]:
                    continue
                limit = 1 if occupied else min(capacity, len(groups[front]))
                var = model.new_int_var(0, limit, f"unit_{sid}_{form}_{int(front)}")
                capacities[var] = limit
                variants[var] = sid, form, front
                per_servant.append(var)
                costs.append(price * var)
                if not occupied:
                    placement[front].append(var)
                if provider:
                    providers.append(provider * var)
                raw = base * (1000 + support_rate + (200 if front else 0)) // 1000
                max_score = (6 * raw + event_flat + sum(max(0, flat) for flat in flats)) * (2 if teapots else 1)
                if not progress["full"]:
                    scores[((weights or {}).get(sid, 1), raw, max_score, event_rate, event_flat, rates, flats)].append(var)
        model.add(sum(per_servant) == 1 if sid in mandatory else sum(per_servant) <= capacity)
    for front in groups:
        model.add(sum(placement[front]) <= len(groups[front]))
        model.add(sum(placement[front]) >= slots_reserved[front])
    free_limit = 1 if crowns is None else sum(var for var, (sid, _, _) in variants.items() if sid in crowns)
    model.add(sum(free.values()) <= free_limit)
    model.add(sum(free.values()) <= free_cap)
    num_servants = sum(variants)
    model.add(num_servants >= 1)
    model.add(num_servants <= own_count)
    model.add(num_cards + len(fixed_costs) <= num_servants + sum(free.values()))
    cost = fixed_cost + sum(costs) + sum(equip_meta[str(ce)]["cost"] * flag for ce, flag in own.items())
    if free_extra:
        cost -= sum(equip_meta[str(ce)]["cost"] * flag for ce, flag in free.items())
    model.add(cost <= budget)

    provider_rate = sum(providers)
    multiplier = 2 if teapots else 1
    earned = []
    for (weight, raw, maximum_gain, event_rate, event_flat, rates, flats), members in scores.items():
        checkpoint()
        if perf_counter() >= deadline:
            return None, None, "unresolved"
        rate = event_rate + provider_rate + sum(value * cards[key] for key, value in zip(card_keys, rates) if value)
        flat = event_flat + sum(value * cards[key] for key, value in zip(card_keys, flats) if value)
        # One attainable payout per scoring profile, using the same integer
        # floors, percentage ceiling as the theoretical engine.
        gross = model.new_int_var(0, (maximum_gain + multiplier - 1) // multiplier, "")
        model.add(1000 * (gross - flat) <= raw * (1000 + rate))
        model.add(gross - flat <= 6 * raw)
        gain = multiplier * gross
        size = sum(members)
        for n in range(1, min(own_count, sum(capacities[v] for v in members)) + 1):
            use = model.new_bool_var("")
            model.add(size >= n).only_enforce_if(use)
            model.add(size < n).only_enforce_if(~use)
            credited = model.new_int_var(0, maximum_gain, "")
            model.add(credited == gain).only_enforce_if(use)
            model.add(credited == 0).only_enforce_if(~use)
            earned.append(credited * int(2 * weight))

    total = sum(earned)
    scale = budget + 1
    model.maximize(total * scale - cost)
    if incumbent:
        baseline, _, lineup, _ = incumbent
        model.add(total >= int(2 * baseline))
        own_hint = {slot[key] for slot in lineup if slot and slot.get("support_type", "own") == "own"
                    for key in ("ce_id", "extra_ce_id") if slot.get(key)}
        support_hint = {lineup[support_index].get(key) for key in ("ce_id", "extra_ce_id")}
        for (ce, assisted), var in cards.items():
            model.add_hint(var, int(ce in (support_hint if assisted else own_hint)))
        form_hint = roster_groups.hints(lineup, support_index)
        for var, profile in variants.items():
            model.add_hint(var, form_hint[profile])

    solver = cp_model.CpSolver()
    if perf_counter() >= deadline:
        return None, None, "unresolved"
    solver.parameters.max_time_in_seconds = max(0.001, deadline - perf_counter())
    remaining = solver.parameters.max_time_in_seconds
    # Preserve the eight-worker portfolio even for half-second proof attempts.
    workers = 2 if remaining < .35 else 8
    solver.parameters.num_search_workers = min(os.cpu_count() or 1, workers)
    status = solve_model(solver, model)
    if status == cp_model.INFEASIBLE:
        return None, None, "infeasible"
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return None, None, "unresolved"
    team = list(fixed)
    free_positions = {front: iter(sorted(indices, key=lambda i: (i not in fixed_costs, i)))
                      for front, indices in groups.items()}
    selected = (profile for var, profile in variants.items() for _ in range(solver.value(var)))
    for sid, form, front in roster_groups.restore(selected):
        index = forced[sid][0] if sid in forced else next(free_positions[front])
        original = original_by_id.get(sid, {})
        team[index] = team[index] | {"form": form} if team[index] else {
            "id": sid, "form": form, "event_rate": original.get("event_rate", 0),
            "event_flat": original.get("event_flat", 0),
        }
    selected_support = [ce for ce in support_options if solver.value(cards[(ce, True)])]
    for key, ce in zip(support_keys, selected_support):
        team[support_index] = team[support_index] | {key: ce, "mlb": True, "extra_mlb": True}
        if key == "extra_ce_id":
            team[support_index]["grand"] = True
    assembled = assign_own_set(team, {ce for ce, flag in own.items() if solver.value(flag)})
    result = measure(assembled) if assembled else None
    if result is None or 2 * result[0] != solver.value(total):
        return None, None, "unresolved"
    upper = result[0] if status == cp_model.OPTIMAL else floor((solver.best_objective_bound + budget) / scale) / 2
    return result, upper, "optimal" if upper == result[0] else "bounded"
