"""Enumerate party-wide CE combinations and solve grouped knapsacks."""

from bond_jobs import checkpoint
from bond_native import compile_bound
from collections import Counter, defaultdict
from functools import lru_cache
from time import perf_counter
from heapq import nsmallest
from itertools import chain, combinations, combinations_with_replacement




PORTRAIT = 9400970
ENCOUNTER = 9308100


def unconditional_chains(cards, costs, effects, support=False):
    """Lower-priority cards require the previous optional card in their chain."""
    groups = defaultdict(list)
    for ce in cards:
        entries = effects.get((ce, True, support), ())
        if not entries or any(g or p or e["scope"] != "party" or e["wearer_traits"] or e["wearer_trait"]
                              for e, g, p in entries):
            continue
        rate = sum(round(e["percent"] * 10) for e, _, _ in entries)
        flat = sum(e["flat_points"] for e, _, _ in entries)
        # Percentage-only and flat-only effects are comparable within their own chain.
        if rate and flat:
            continue
        groups[(costs[ce], bool(flat))].append((-(flat or rate), ce))
    return [tuple(ce for _, ce in sorted(group)) for group in groups.values() if len(group) > 1]


def combinations_with_chains(cards, chains, maximum, reject=None):
    chained = {ce for chain in chains for ce in chain}
    plain = [ce for ce in cards if ce not in chained]

    def visit(index, left, prefix):
        if reject and reject(prefix):
            return
        if index == len(chains):
            for count in range(min(left, len(plain)), -1, -1):
                for subset in combinations(plain, count):
                    yield prefix + subset
            return
        chain = chains[index]
        for count in range(min(left, len(chain)), -1, -1):
            yield from visit(index + 1, left - count, prefix + chain[:count])

    return visit(0, maximum, ())


def local_blocks(active, mandatory, options, providers, crowns, size, limit):
    """Only merge after the complete outfit and provider rate have been fixed."""
    buckets = {}
    for sid in sorted(active, key=lambda i: (i not in mandatory, i)):
        signature = tuple((front, tuple((price, gain) for price, (gain, _) in sorted(row.items())))
                          for front, row in options[sid].items())
        key = (sid if sid in mandatory else None, providers[sid], sid in crowns, signature)
        members = buckets.setdefault(key, [])
        members.extend([sid] * min(size(sid), limit - len(members)))
    return tuple(tuple(members) for members in buckets.values())


def solve_knapsack(*, fixed, positions, support_index, support_keys, support_options, own_options,
                   required, required_ce, own_count, ce_limit, budget, eligible,
                   state, base, bond15, teapots, effects,
                   equip_meta, servant_cost, measure, original_by_id, forms_for, stats, free_extra, crowns,
                   signature_for, matrix, deadline, diverse, fixed_costs, assign_own_set, roster_groups, portfolio_cache, local_merge, free_cap=5, rank_pool=None, shared_search=None):
    """Return best feasible teams and whether all eligible combinations were visited."""
    support = fixed[support_index]
    keys = ("ce_id", "extra_ce_id")
    locked_support = [(support[key], True) for key in keys if support.get(key)]
    if any(slot and i != support_index and (slot.get("grand") or any(slot.get(key) for key in keys))
           for i, slot in enumerate(fixed)):
        return [], False
    effect_keys = {(ce, False) for ce in own_options} | {(ce, True) for ce in support_options}
    effect_keys.update(locked_support)

    def entries(ce, assisted):
        for effect, groups, partial in effects.get((ce, True, assisted), ()):
            conditional_wearer = effect["scope"] != "party" or effect["wearer_traits"] or effect["wearer_trait"]
            if assisted and support["id"] == 0 and conditional_wearer:
                continue
            yield effect, groups, partial

    all_effects = {(ce, assisted): list(entries(ce, assisted)) for ce, assisted in effect_keys}
    if any(e["scope"] != "party" or e["wearer_traits"] or e["wearer_trait"]
           for values in all_effects.values() for e, _, _ in values):
        return [], False

    forced = {slot["id"]: (index, slot) for index, slot in enumerate(fixed)
              if slot and index != support_index}
    front_slots = [i for i in positions if i < 3]
    back_slots = [i for i in positions if i >= 3]
    reserved_front = sum(i in fixed_costs for i in front_slots)
    reserved_back = sum(i in fixed_costs for i in back_slots)
    budget -= sum(fixed_costs.values())
    card_limit = ce_limit - len(fixed_costs)
    support_front = 40 if support_index < 3 else 0
    front_base = base * (1200 + support_front) // 1000
    back_base = base * (1000 + support_front) // 1000
    rate_multiplier = 2 if teapots else 1
    mandatory = required | forced.keys()
    ids = sorted(mandatory if len(mandatory) == own_count else set(eligible) | forced.keys())
    size = roster_groups.size
    costs = {ce: equip_meta[str(ce)]["cost"] for ce in own_options}
    optional = sorted(set(own_options) - required_ce)
    support_chains = unconditional_chains(support_options, dict.fromkeys(support_options, 0), effects, True)
    support_combos = list(combo for combo in combinations_with_chains(support_options, support_chains, len(support_keys))
                          if len(combo) == len(support_keys))
    multi = crowns is not None
    crown_ids = set(ids).intersection(crowns or ())
    # Partial states may still acquire free slots. Use a lower cost bound until
    # the final number of selected crowns is known.
    max_free = (min(sum(map(size, crown_ids)), own_count - len(mandatory - crown_ids))
                if multi else int(free_extra))

    max_free = min(free_cap, max_free)

    def outfit_cost(cards):
        return sum(sorted((costs[ce] for ce in cards), reverse=True)[max_free:])

    required_cost = outfit_cost(required_ce)
    if not support_combos or required_cost > budget:
        return [], True

    forms_by_sid = {}
    providers = {}
    scoring_context = {}
    for sid in ids:
        progress = state[sid]
        providers[sid] = progress["team_rate"]
        forced_entry = forced.get(sid)
        roles = (forced_entry[0] < 3,) if forced_entry else (True, False)
        original = forced_entry[1] if forced_entry else original_by_id.get(sid, {})
        event_rate, event_flat = original.get("event_rate", 0), original.get("event_flat", 0)
        if perf_counter() >= deadline:
            return [], False
        scoring_context[sid] = not progress["full"], roles, event_rate, event_flat
        profiles = {}
        for form in forms_for(sid):
            profile = matrix[sid, form]
            signature = frozenset(profile.items())
            price = servant_cost(sid, form)
            if signature not in profiles or price < profiles[signature][1]:
                profiles[signature] = (form, price, profile)
        forms_by_sid[sid] = tuple(profiles.values())

    # Distinct reachable party rates, including Mash and bond 15 stacking.
    totals = {(0, sum(providers[sid] for sid in mandatory))}
    for sid in ids:
        if sid not in mandatory and providers[sid]:
            totals |= {(n+k, rate+k*providers[sid]) for n, rate in totals
                       for k in range(1, min(size(sid), own_count-len(mandatory)-n)+1)}
    rates_possible = sorted({rate for _, rate in totals})
    cheapest = {sid: min(cost for _, cost, _ in forms) for sid, forms in forms_by_sid.items()}
    mandatory_cost = sum(cheapest[sid] for sid in mandatory)
    # Exact minimum roster COST for each feasible (headcount, crowns) pair.
    # Ignore placement restrictions here: a relaxed minimum is safe for pruning.
    floors = {(len(mandatory), len(mandatory & crown_ids)): mandatory_cost}
    for sid in ids:
        if sid in mandatory:
            continue
        for (n, nc), spent in list(floors.items()):
            for copies in range(1, min(size(sid), own_count-n)+1):
                key = n+copies, nc+copies*(sid in crown_ids)
                floors[key] = min(floors.get(key, float("inf")), spent+copies*cheapest[sid])

    def attainable(prices):
        for (n, nc), spent in floors.items():
            slots = min(nc, free_cap) if multi else int(free_extra)
            if n and n+slots >= len(prices)+len(fixed_costs) and spent+sum(prices[slots:]) <= budget:
                return True
        return False

    max_roster_cost = sum(sorted(
        (max(cost for _, cost, _ in forms) for sid, forms in forms_by_sid.items() for _ in range(size(sid))), reverse=True
    )[:own_count])
    optional_pruned = {ce for ce in optional if not any(
        scoring_context[sid][0] and any((ce, False) in profile for _, _, profile in forms)
        for sid, forms in forms_by_sid.items()
    )}
    optional = [ce for ce in optional if ce not in optional_pruned]
    stats["inactive"] = len(optional_pruned)
    stats["inactive_ids"] = sorted(optional_pruned)
    chains = unconditional_chains(optional, costs, effects)
    predecessor = {lower: higher for chain in chains for higher, lower in zip(chain, chain[1:])}

    replacements = defaultdict(list)
    for alternative in optional:
        entries = all_effects[(alternative, False)]
        if not entries or any(groups or partial or effect["flat_points"] for effect, groups, partial in entries):
            continue
        for ce in (PORTRAIT, ENCOUNTER):
            if ce not in optional:
                continue
            rate = sum(round(effect["percent"] * 10) for effect, _, _ in entries)
            if (ce == PORTRAIT and rate >= 50) or (ce == ENCOUNTER and rate >= 100):
                replacements[ce].append(alternative)

    def dominated_combo(own, support_cards, cost):
        present = set(own)
        for ce in present & replacements.keys():
            for alternative in replacements[ce]:
                if alternative in present or (alternative in predecessor and predecessor[alternative] not in present):
                    continue
                delta_cost = costs[alternative] - costs[ce]
                if delta_cost > 0 and cost + delta_cost + max_roster_cost > budget:
                    continue
                background = [(card, False) for card in own if card != ce] + support_cards
                if ce == ENCOUNTER and delta_cost <= 0:
                    return True
                nonworse = True
                strict_mandatory = False
                for sid, (earns, roles, event_rate, event_flat) in scoring_context.items():
                    if not earns or (ce == ENCOUNTER and sid not in mandatory):
                        continue
                    strict_for_every_form = True
                    for _, _, profile in forms_by_sid[sid]:
                        old_rate, old_flat = profile.get((ce, False), (0, 0))
                        new_rate = profile.get((alternative, False), (0, 0))[0]
                        max_rate = event_rate + rates_possible[-1] + sum(
                            profile.get(key, (0, 0))[0] for key in background
                        )
                        rate_difference = min(max_rate + new_rate, 5000) - min(max_rate + old_rate, 5000)
                        low_base = front_base if roles == (True,) else back_base
                        increment = low_base * rate_difference // 1000 - old_flat
                        nonworse &= increment >= 0
                        strict_for_every_form &= increment > 0
                    strict_mandatory |= sid in mandatory and strict_for_every_form
                    if not nonworse:
                        break
                if nonworse and (delta_cost <= 0 or strict_mandatory):
                    return True
        return False

    def portfolio_ceiling(card_keys, own_totals=None):
        # Order the search by how much a *shared* collection can contribute
        # across a plausible roster. This is a priority, never a pruning rule.
        mandatory_value = 0
        optional_values = []
        for sid, (earns, roles, event_rate, event_flat) in scoring_context.items():
            raw = front_base if True in roles else back_base
            high = 0
            for index, (_, _, profile) in enumerate(forms_by_sid[sid]):
                rates, flats = zip(*(profile.get(key, (0, 0)) for key in card_keys)) if card_keys else ((), ())
                own_rate, own_flat = own_totals[sid][index] if own_totals is not None else (0, 0)
                value = (raw * (1000 + min(5000, event_rate + own_rate + sum(rates))) // 1000
                         + event_flat + own_flat + sum(flats))
                high = max(high, value * rate_multiplier if earns else 0)
            if sid in mandatory:
                mandatory_value += high
            else:
                optional_values.extend([high] * size(sid))
        return mandatory_value + sum(sorted(optional_values, reverse=True)[:own_count - len(mandatory)])

    def seed_portfolios():
        # Unconditional chains can otherwise visit many inexpensive but weak
        # sets first. Seed the DP with mixed conditional/unconditional sets.
        support_rank = sorted(support_combos, key=lambda combo: -portfolio_ceiling(
            locked_support + [(ce, True) for ce in combo]
        ))[:3]
        if not optional:
            return []
        ranked = sorted(optional, key=lambda ce: (-portfolio_ceiling([(ce, False)]), costs[ce], ce))
        candidate_cards = set(ranked[:10])
        for ce in tuple(candidate_cards):
            previous = predecessor.get(ce)
            while previous is not None and previous not in candidate_cards:
                candidate_cards.add(previous)
                previous = predecessor.get(previous)
        ordered = [ce for ce in ranked if ce in candidate_cards]
        maximum = min(len(ordered), card_limit - len(required_ce))
        def proposals():
            sizes = range(maximum, max(0, maximum - 3), -1)
            if multi and max_free:
                # Start with portfolios for every attainable number of crowns.
                # Otherwise a short search spends its budget only on full crown teams.
                ordinary = max(0, own_count - len(fixed_costs) - len(required_ce))
                sizes = range(min(maximum, max(1, ordinary)), maximum + 1)
            iterators = [combinations(ordered, size) for size in sizes]
            if not multi or not max_free:
                iterators = [chain.from_iterable(iterators)]
            while iterators:
                for iterator in iterators[:]:
                    combo = next(iterator, None)
                    if combo is None:
                        iterators.remove(iterator)
                        continue
                    checkpoint()
                    if perf_counter() >= seed_deadline:
                        return
                    own = (*sorted(required_ce), *combo)
                    cost = outfit_cost(own)
                    if not attainable(sorted((costs[c] for c in own), reverse=True)) or any(
                        ce in predecessor and predecessor[ce] not in combo for ce in combo
                    ):
                        continue
                    own_cards = [(ce, False) for ce in own]
                    own_totals = {}
                    for sid, profiles in forms_by_sid.items():
                        totals = own_totals[sid] = []
                        for _, _, profile in profiles:
                            rates, flats = zip(*(profile.get(key, (0, 0)) for key in own_cards))
                            totals.append((sum(rates), sum(flats)))
                    for aid in support_rank:
                        score = portfolio_ceiling(locked_support + [(ce, True) for ce in aid], own_totals)
                        yield score, cost, tuple(sorted(combo)), aid

        # Include early strong portfolios even when a longer search sees many
        # ties with an optimistic but unattainable score.
        proposals_seen = list(proposals())
        priority = lambda row: (-row[0], row[1])
        best_seeds = list(dict.fromkeys(
            nsmallest(2, proposals_seen[:24], key=priority) +
            nsmallest(12, proposals_seen, key=priority)
        ))
        if multi and max_free:
            representatives = {}
            for row in sorted(proposals_seen, key=priority):
                representatives.setdefault(len(row[2]), row)
            best_seeds = list(dict.fromkeys([representatives[n] for n in sorted(representatives)] + best_seeds))
        return [(extra, aid) for _, _, extra, aid in best_seeds]

    def shared_seeds():
        # Seed correlated own/support choices before independently ranked cards.
        # Matching several members makes a conditional card valuable on both sides.
        if required_ce or mandatory or not support_keys or len(ids) < 40:
            return []
        common = set(optional).intersection(support_options)
        patterns = defaultdict(int)
        for sid, forms in forms_by_sid.items():
            if not scoring_context[sid][0]:
                continue
            for _, _, profile in forms:
                pattern = tuple(sorted(c for c in common if profile.get((c, False), (0,))[0] > 100))
                if len(pattern) >= 2:
                    patterns[pattern] += size(sid)
        if not patterns:
            return []
        counts = Counter()
        for pattern, frequency in patterns.items():
            if len(pattern) > 12:
                continue
            for n in range(2, min(5, len(pattern))+1):
                for subset in combinations(pattern, n):
                    counts[subset] += frequency
        def overlap(cards):
            return sum(min(own_count, counts[sub]) for n in range(2, len(cards)+1)
                       for sub in combinations(cards, n))
        ranked = sorted(counts, key=lambda cards: (-overlap(cards), cards))[:6]
        unconditional = sorted((c for c in optional if not any(g or p for _, g, p in all_effects[c, False])),
                               key=lambda c: (-sum(e["percent"]*base/100 + e["flat_points"]
                                                   for e, _, _ in all_effects[c, False]), c))
        proposals = []
        for cards in ranked:
            if len(cards) > card_limit:
                continue
            pairs = sorted(combinations(cards, 2), key=lambda pair: (-counts[pair], pair))
            support_pair = pairs[0]
            aid = support_pair if len(support_keys) == 2 else (support_pair[0],)
            for n in range(min(card_limit, own_count+int(free_extra)), len(cards)-1, -1):
                fillers = [c for c in unconditional if c not in cards]
                combo = tuple(sorted((*cards, *fillers[:n-len(cards)])))
                if attainable(sorted((costs[c] for c in combo), reverse=True)):
                    proposals.append((combo, aid))
                    break
        return proposals

    seed_deadline = perf_counter() + min(.13, max(0, deadline - perf_counter()) * 0.18)
    best = []
    seen = {}
    if shared_search is None:
        shared_search = {}
    # Share only ordering across rows. Each layout checks its own scores and budget.
    seed_key = (tuple(optional), tuple(sorted(required_ce)), tuple(support_options),
                tuple(locked_support), len(support_keys), card_limit)
    seeds = shared_search.get(seed_key)
    stats["shared_seeds"] = len(seeds or ())
    if seeds is None:
        seeds = seed_portfolios() if len(optional) > 6 and len(ids) > 8 else []
        seeds = list(dict.fromkeys(shared_seeds() + seeds))
        shared_search[seed_key] = seeds
    seeded = set(seeds)
    def over_budget(prefix):
        # Adding a card cannot reduce paid cost, even with free slots.
        if outfit_cost((*required_ce, *prefix)) + mandatory_cost > budget:
            stats["branches"] += 1
            return True
        return False

    regular = ((tuple(sorted(extra)), support_combo)
               for extra in combinations_with_chains(optional, chains, card_limit - len(required_ce), over_budget)
               for support_combo in support_combos)
    fixed_forms = len(mandatory) == own_count and all(len(forms_by_sid[sid]) == 1 for sid in ids)
    if fixed_forms:
        flexible_ids = [sid for sid in ids if sid not in forced]
        fixed_positions = {sid: index < 3 for sid, (index, _) in forced.items()}
        fixed_layouts = []
        for count in range(max(0, len(flexible_ids) - len(back_slots)), min(len(front_slots), len(flexible_ids)) + 1):
            for front_ids in combinations(flexible_ids, count):
                fixed_layouts.append(tuple((sid, fixed_positions.get(sid, sid in front_ids)) for sid in ids))
    # Bound the cache to this position search. Equivalent outfits frequently yield
    # identical transitions, but the actual form to restore belongs to each member.
    @lru_cache(maxsize=512)
    def transitions(choices, capacity, locked, provider, crown):
        moves = []
        for n in range(1, capacity + 1):
            for block in combinations_with_replacement(choices, n):
                front = sum(x[0] for x in block)
                nf, nb = (0, 0) if locked else (front, n-front)
                if nf > len(front_slots) or nb > len(back_slots):
                    continue
                moves.append((sum(x[1] for x in block), nf, nb, n*provider,
                              n if crown else 0, sum(x[2] for x in block), block))
        return moves

    # One bit per available copy. Maxima across forms relax form consistency.
    masks = defaultdict(dict)
    universe = 0
    for sid in ids:
        if not scoring_context[sid][0]:
            continue
        bits = ((1 << min(size(sid), own_count)) - 1) << universe.bit_length()
        universe |= bits
        for key in effect_keys:
            rate = max(profile.get(key, (0, 0))[0] for _, _, profile in forms_by_sid[sid])
            if rate > 0:
                masks[key][rate] = masks[key].get(rate, 0) | bits
    max_flat = {key: max([0] + [p.get(key, (0, 0))[1] for forms in forms_by_sid.values()
                               for _, _, p in forms]) for key in effect_keys}
    event = max([0] + [ctx[2] for ctx in scoring_context.values()])
    event_flat_max = max([0] + [ctx[3] for ctx in scoring_context.values()])
    bases = sorted([front_base] * (3 - int(support_index < 3)) +
                   [back_base] * (3 - int(support_index >= 3)), reverse=True)[:own_count]

    def mask_bound(keys):
        # Partition bit sets by cumulative bonus, then relax COST and mandatory seats.
        bins = {event + rates_possible[-1]: universe}
        fixed_points = event_flat_max
        for key in keys:
            fixed_points += max_flat[key]
            if not masks[key]:
                continue
            updated = {}
            for rate, bits in bins.items():
                for delta, hit in masks[key].items():
                    match = bits & hit
                    if match:
                        updated[rate+delta] = updated.get(rate+delta, 0) | match
                        bits ^= match
                if bits:
                    updated[rate] = updated.get(rate, 0) | bits
            bins = updated
        remaining = iter(bases)
        # Rounding only after summing gives an upper bound for any permutation.
        total = 0
        for rate in sorted(bins, reverse=True):
            for _ in range(min(own_count, bins[rate].bit_count())):
                raw = next(remaining, None)
                if raw is None:
                    return total // 1000 * rate_multiplier
                total += raw * (1000 + min(rate, 5000)) + fixed_points * 1000
        return total // 1000 * rate_multiplier

    native = compile_bound(forms_by_sid, scoring_context, effect_keys, size, mandatory,
                           crown_ids, front_base, back_base, 3-int(support_index < 3), own_count)
    stats.update(mask_pruned=0, state_pruned=0, option_hits=0, native_checks=0, native_pruned=0)
    def restore_path(node):
        blocks = []
        while node:
            node, block = node
            blocks.append(block)
        return tuple(chain.from_iterable(reversed(blocks)))

    previous_own = None
    own_profiles = {}
    for extra, support_combo in chain(seeds, (pair for pair in regular if pair not in seeded)):
        checkpoint()
        if perf_counter() >= deadline:
            return best, False
        own = (*sorted(required_ce), *extra)
        cost = outfit_cost(own)
        if cost + mandatory_cost > budget:
            continue
        stats["portfolios"] += 1
        support_cards = locked_support + [(ce, True) for ce in support_combo]
        prices = sorted((costs[ce] for ce in own), reverse=True)
        if not attainable(prices):
            stats["bounded"] += 1
            continue
        paid_by_count = [sum(prices[n:]) for n in range(max_free+1)] if multi else [cost]
        if not multi and dominated_combo(own, support_cards, cost):
            stats["dominated"] += 1
            continue
        cache_key = (tuple(sorted(own)), tuple(sorted(support_cards)))
        if not diverse and len(best) >= 5:
            keys = [(ce, False) for ce in own] + support_cards
            if native:
                stats["native_checks"] += 1
                minimum = max(0, len(own)+len(fixed_costs)-own_count) if multi else 0
                if native(keys, rates_possible[-1], minimum)*rate_multiplier < best[4][0]:
                    stats["native_pruned"] += 1
                    continue
            elif mask_bound(keys) < best[4][0]:
                stats["mask_pruned"] += 1
                continue
        combo_profiles = portfolio_cache.get(cache_key)
        if combo_profiles is None:
            if own != previous_own:
                own_profiles = {}
                own_keys = [(ce, False) for ce in own]
                for sid in ids:
                    _, _, event_rate, event_flat = scoring_context[sid]
                    available_cost = budget - cost - mandatory_cost + (cheapest[sid] if sid in mandatory else 0)
                    profiles = own_profiles[sid] = []
                    for form, price, profile in forms_by_sid[sid]:
                        if price <= available_cost:
                            rate, flat = event_rate, event_flat
                            for key in own_keys:
                                addition_rate, addition_flat = profile.get(key, (0, 0))
                                rate += addition_rate
                                flat += addition_flat
                            profiles.append((form, price, rate, flat, profile))
                previous_own = own
            combo_profiles = {}
            for sid, profiles in own_profiles.items():
                combined = combo_profiles[sid] = []
                for form, price, rate, flat, profile in profiles:
                    for key in support_cards:
                        addition_rate, addition_flat = profile.get(key, (0, 0))
                        rate += addition_rate
                        flat += addition_flat
                    combined.append((form, price, rate, flat))
            if len(portfolio_cache) >= 128:
                portfolio_cache.pop(next(iter(portfolio_cache)))
            portfolio_cache[cache_key] = combo_profiles
        else:
            stats["portfolio_hits"] += 1
        for target_providers in rates_possible:
            # (cost, added front seats, added back seats, 15-bond sources)
            options_by_sid = {}
            optional_maxima = []
            role_caps = {True: [], False: []}
            mandatory_maximum = 0
            # Compute identical projected gain tables once per outfit.
            shared = {}
            for sid in ids:
                earns, roles, _, _ = scoring_context[sid]
                signature = earns, roles, tuple(combo_profiles[sid])
                if signature in shared:
                    by_position, ceiling, peaks = shared[signature]
                    options_by_sid[sid] = by_position
                    stats["option_hits"] += 1
                    if sid in mandatory:
                        mandatory_maximum += ceiling
                    else:
                        optional_maxima.extend([ceiling] * size(sid))
                    if sid not in forced:
                        for front, peak in peaks:
                            role_caps[front].extend([peak] * size(sid))
                    continue
                by_position, peaks = {}, []
                for front in roles:
                    raw = front_base if front else back_base
                    options = {}
                    for form, price, rate, flat in combo_profiles[sid]:
                        gain = ((raw * (1000 + min(rate + target_providers, 5000)) // 1000
                                          + flat) * rate_multiplier if earns else 0)
                        if price not in options or gain > options[price][0]:
                            options[price] = gain, form
                    by_position[front] = options
                    if sid not in forced:
                        peak = max((gain for gain, _ in options.values()), default=0)
                        peaks.append((front, peak))
                        role_caps[front].extend([peak] * size(sid))
                options_by_sid[sid] = by_position
                ceiling = max((gain for options in by_position.values() for gain, _ in options.values()), default=0)
                shared[signature] = by_position, ceiling, peaks
                if sid in mandatory:
                    mandatory_maximum += ceiling
                else:
                    optional_maxima.extend([ceiling] * size(sid))
            upper_bound = mandatory_maximum + sum(sorted(optional_maxima, reverse=True)[:own_count - len(mandatory)])
            # Relax the identity constraint between rows, but respect the number of
            # front/back seats and the actual role of each locked member.
            locked_cap = sum(max((v[0] for v in options_by_sid[sid][i < 3].values()), default=0)
                             for sid, (i, _) in forced.items())
            row_bound = locked_cap + sum(sorted(role_caps[True], reverse=True)[:len(front_slots)])
            row_bound += sum(sorted(role_caps[False], reverse=True)[:len(back_slots)])
            upper_bound = min(upper_bound, row_bound)
            if not diverse and len(best) >= 5 and upper_bound < best[4][0]:
                stats["bounded"] += 1
                continue
            if fixed_forms:
                feasible = []
                if own_count + (max_free if multi else int(free_extra)) >= len(own) + len(fixed_costs):
                    for layout in fixed_layouts:
                        nf = sum(front for sid, front in layout if sid not in forced)
                        if nf < reserved_front or len(flexible_ids) - nf < reserved_back:
                            continue
                        score = spent = 0
                        selected = []
                        for sid, front in layout:
                            choices = options_by_sid[sid][front]
                            if not choices:
                                break
                            price, (gain, form) = next(iter(choices.items()))
                            score += gain
                            spent += price
                            selected.append((sid, form, front))
                        else:
                            if spent + cost <= budget:
                                feasible.append((score, spent, tuple(selected)))
            else:
                # For each role, cheaper alternatives of the same provider type
                # can replace an optional member without changing anyone else's gain.
                # Count distinct IDs, leaving enough unused replacements for five paths.
                active = set(mandatory)
                for front in (True, False):
                    leaders = defaultdict(dict)
                    entries = sorted((price, -gain, sid) for sid in ids if sid not in mandatory
                                     for price, (gain, _) in options_by_sid[sid][front].items())
                    for price, negative, sid in entries:
                        table = leaders[providers[sid], sid in crown_ids]
                        if sid not in table and len(table) >= own_count + (19 if diverse else 4):
                            worst = max(table, key=table.get)
                            if table[worst] <= negative:
                                continue
                            del table[worst]
                        active.add(sid)
                        table[sid] = min(negative, table.get(sid, negative))
                dp = {0: [(0, None)]}
                blocks = local_blocks(active, mandatory if local_merge else active, options_by_sid,
                                      providers, crown_ids, size, own_count)
                stats["local_before"] += len(active)
                stats["local_after"] += len(blocks)
                for members in blocks:
                    sid = members[0]
                    if perf_counter() >= deadline:
                        return best, False
                    locked = sid in forced
                    next_dp = {} if sid in mandatory else dict(dp)
                    choices = tuple((front, price, gain) for front, row in options_by_sid[sid].items()
                                    for price, (gain, _) in sorted(row.items()))
                    moves = []
                    for price, nf, nb, dr, dc, gain, block in transitions(
                            choices, len(members), locked, providers[sid], sid in crown_ids):
                        selected = tuple((member, options_by_sid[member][pos][cost][1], pos)
                                         for member, (pos, cost, _) in zip(members, block))
                        moves.append((price, nf, nb, dr, dc, gain, selected))
                    # 10 cost bits, 2 per row count, 3 crowns, remaining bits rate.
                    for packed, paths in dp.items():
                        spent, nfront, nback = packed & 1023, (packed >> 10) & 3, (packed >> 12) & 3
                        nc, np = (packed >> 14) & 7, packed >> 17
                        for price, df, db, dr, dc, gain, block in moves:
                            nf, nb = nfront + df, nback + db
                            if (nf > len(front_slots) or nb > len(back_slots) or np + dr > target_providers
                                    or spent + price + cost > budget):
                                continue
                            key = ((spent + price) | (nf << 10) | (nb << 12) |
                                   (min(nc + dc, free_cap) << 14) | ((np + dr) << 17))
                            old = next_dp.get(key, [])
                            if len(old) >= 5 and paths[0][0] + gain <= old[-1][0]:
                                continue
                            additions = [(score + gain, (selected, block)) for score, selected in paths]
                            next_dp[key] = sorted(old + additions, key=lambda item: -item[0])[:5]
                    # Distinct scores survive role merging. Compare identical
                    # remaining seats, providers and crowns in increasing COST.
                    if len(next_dp) > 96 and not diverse:
                        floor = {}
                        for code in sorted(next_dp):
                            group = code >> 10
                            rows = next_dp[code]
                            if floor.get(group, -1) > rows[0][0]:
                                del next_dp[code]
                                stats["state_pruned"] += 1
                            elif len(rows) == 5 and (not rank_pool or len({r[0] for r in rows}) == 5):
                                floor[group] = max(floor.get(group, -1), rows[-1][0])
                    dp = next_dp
                    if not dp:
                        break
                feasible = [
                    (score, spent + paid_by_count[nc] - cost, selected)
                    for code, paths in dp.items()
                    for spent, nf, nb, np, nc in [(code & 1023, (code >> 10) & 3, (code >> 12) & 3,
                                                   code >> 17, (code >> 14) & 7)]
                    for score, selected in paths
                    if np == target_providers and selected and nf >= reserved_front and nb >= reserved_back
                    and spent + paid_by_count[nc] <= budget
                    and len(own) + len(fixed_costs) <= nf + nb + len(forced) + (nc if multi else int(free_extra))
                ]
            for _, spent, selected in nsmallest(40 if diverse else 15, feasible, key=lambda row: (-row[0], row[1])):
                team = list(fixed)
                fronts, backs = iter(front_slots), iter(back_slots)
                if not fixed_forms:
                    selected = restore_path(selected)
                for sid, form, position in roster_groups.restore(selected):
                    i = forced[sid][0] if sid in forced else next(fronts if position else backs)
                    original = original_by_id.get(sid, {})
                    team[i] = (team[i] or {
                        "event_rate": original.get("event_rate", 0), "event_flat": original.get("event_flat", 0),
                    }) | {"id": sid, "form": form}
                for key, ce in zip(support_keys, support_combo):
                    team[support_index] = team[support_index] | {key: ce}
                    if key == "extra_ce_id":
                        team[support_index]["grand"] = True
                team = assign_own_set(team, set(own))
                if team is None:
                    continue
                signature = signature_for(team)
                final_cost = spent + cost + sum(fixed_costs.values())
                if signature not in seen or final_cost < seen[signature]:
                    measured = measure(team)
                    if measured:
                        if signature in seen:
                            best = [row for row in best if signature_for(row[2]) != signature]
                        seen[signature] = measured[1]
                        best.append(measured)
            if rank_pool:
                best = rank_pool(best, 20, display=True)
            else:
                best.sort(key=lambda row: (-row[0], row[1]))
            del best[80 if diverse else 20:]
    return best, True
