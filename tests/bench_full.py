"""Offline desktop matrix. Run with python -B tests/bench_full.py."""
import csv
from time import perf_counter

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
import bond_planner as b

CROWNS = [100100, 200200, 300400, 400200, 500300, 600500, 700600, 900100, 1100200]
MODES = (("normal", 855), ("grand", 4748), ("finale", 5436))


def roster(region):
    snap = b.demo_snapshot(region)
    dictionary = b.servant_dictionary(region)
    meta = b.formation_metadata(region)["servant"]
    for row in snap["roster"]:
        sid = row["servant_id"]
        row.update(b.presentation(sid, meta[str(sid)].get("class"), dictionary))
    snap["owned_equips"] = {str(k): v for k, v in b.family_inventory(snap["owned_equips"]).items()}
    return snap


def validate(snap, scenario, result):
    slots = result["slots"]
    party, _, owned, units, base, *_ = b.parse_scenario(dict(scenario, slots=slots), snap)
    ids = [x["id"] for x in party if not x["support"]]
    assert len(ids) == len(set(ids)) == 5
    gains = b.theoretical_band(party, {sid: {"level": 0} for sid in ids}, base, False, True)
    assert sum(g["theoretical"] for g in gains) == result["score"]
    meta = b.formation_metadata(snap["region"])
    cost = 0
    cards = []
    for row in party:
        if row["support"]:
            continue
        sid = row["id"]
        slot = slots[row["index"]]
        form = str(slot["form"])
        info = meta["servant"][str(sid)]
        costume = units[sid]["costumes"].get(form, {}).get("id", form)
        assert form in owned[sid]["forms"] or row["finale_mash"]
        cost += 16 if row["finale_mash"] else info["forms"].get(
            str(costume), info["forms"].get(form, info["cost"]))
        if slot.get("ce_id"):
            cost += meta["equip"][str(slot["ce_id"])]["cost"]
            cards.append(slot["ce_id"])
        if slot.get("extra_ce_id"):
            assert scenario["grand_battle"] or (scenario["multi_grand"] and sid in CROWNS)
            cards.append(slot["extra_ce_id"])
    assert len(cards) == len(set(cards))
    assert all(str(card) in snap["owned_equips"] for card in cards)
    assert cost == result["cost"] <= 116


def run(budgets=(1, 5, 30)):
    out = csv.writer(sys.stdout, lineterminator="\n")
    out.writerow("budget region run mode ms prepare status evaluated score cost removed groups cached teams upper local_before local_after hits".split())
    for seconds in budgets:
        for region in ("CN", "JP"):
            snap = roster(region)
            meta = b.formation_metadata(region)
            effects = b.master_data(region)[1]
            if hasattr(b, "static_index"):
                assert b.static_index(region)
            for k in range(3 if seconds == 5 else 1):
                for offset in range(3):
                    mode, base = MODES[(k+offset+2) % 3]
                    scenario = dict(slots=[None]*6, quest=dict(base=base), grand_battle=mode=="grand",
                                    multi_grand=mode=="finale", grand_ids=CROWNS if mode=="finale" else [],
                                    double_support=True, bond15=True)
                    body = dict(filters=dict(position_only=True, seconds=seconds, cost=116), scenario=scenario)
                    start = perf_counter()
                    result = b.recommend(body, snap, meta, b.parse_scenario, b.theoretical_band,
                                         b.bond15_overrides, b.integer, b.InputError, effects)
                    elapsed = round((perf_counter()-start)*1000, 2)
                    teams = result["results"]
                    assert len(teams) == 5
                    for team in teams:
                        validate(snap, scenario, team)
                    stats = result["pruning"]
                    out.writerow([seconds, region, k, mode, elapsed, result["timing"]["prepare"],
                                  result["proof"]["status"], result["evaluated"], teams[0]["score"],
                                  teams[0]["cost"], stats["compressed"], stats.get("groups"),
                                  stats.get("cached_forms"), len(teams), result["proof"]["upper_bound"],
                                  stats["local_before"], stats["local_after"], stats["portfolio_hits"]])
                    sys.stdout.flush()


if __name__ == "__main__":
    run(tuple(map(int, sys.argv[1:])) or (1, 5, 30))
