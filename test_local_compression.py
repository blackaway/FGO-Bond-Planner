"""Check fixed-outfit compression against the same DP without local merging."""
import unittest
from unittest.mock import patch

from bench_bond import run
from bench_full import roster
from bond_knapsack import local_blocks


class LocalCompression(unittest.TestCase):
    def test_member_capacity_and_boundaries(self):
        active = set(range(1, 9))
        providers = dict.fromkeys(active, 0)
        providers[5] = 250
        options = {i: {True: {12: (1200, i)}, False: {12: (1000, i)}} for i in active}
        options[6][False] = {12: (1001, 6)}
        options[7][True] = {16: (1200, 7)}
        blocks = local_blocks(active, {4}, options, providers, {3}, lambda i: 2 if i == 1 else 1, 3)
        self.assertEqual(blocks, ((4,), (1, 1, 2), (3,), (5,), (6,), (7,)))

    def test_portfolios_and_reconstruction(self):
        snap = roster("CN")
        rows = snap["roster"][:12]
        snap["roster"] = [dict(row, class_id=i+1, forms={str(i%4): "base"})
                          for i, row in enumerate(rows)]
        snap["owned_equips"] = {str(i): 1 for i in (9401970, 9407850, 9408390, 9408590)}
        crowns = [x["servant_id"] for x in rows[:4]]
        merged = hits = 0

        def separate(active, mandatory, *args):
            return local_blocks(active, active, *args)

        for mode in ({}, dict(grand_battle=True), dict(multi_grand=True, grand_ids=crowns)):
            pool = snap
            if mode.get("grand_battle"):
                pool = dict(snap, roster=[dict(r, class_id=1) for r in snap["roster"]])
            for cost in (44, 65, 92):
                filters = dict(count=4, cost=cost, support_ce=9403520, position_only=True)
                if mode:
                    filters["extra_support_ce"] = 9407850
                if cost == 65:
                    filters.update(required_servants=crowns[:1], fixed_costs={"2": 3})
                with patch("bond_knapsack.local_blocks", separate):
                    plain = run(pool, filters, **mode)
                result = run(pool, filters, **mode)
                stats = result["pruning"]
                merged += stats["local_before"] - stats["local_after"]
                hits += stats["portfolio_hits"]
                with self.subTest(mode=mode, cost=cost):
                    for output in (plain, result):
                        self.assertEqual(output["proof"]["status"], "optimal")
                        for team in output["results"]:
                            own = [slot for slot in team["slots"] if slot and slot.get("support_type","own")=="own"]
                            self.assertEqual(len(own), len({s["id"] for s in own}))
                            self.assertLessEqual(team["cost"], cost)
                            for slot in own:
                                row = next(x for x in snap["roster"] if x["servant_id"] == slot["id"])
                                self.assertIn(str(slot["form"]), row["forms"])
                    for key in ("score", "cost"):
                        self.assertEqual(plain["results"][0][key], result["results"][0][key])
        self.assertGreater(merged, 0)
        self.assertGreater(hits, 0)

    def test_diversity_keeps_individual_choices(self):
        snap = roster("CN")
        snap["roster"] = snap["roster"][:10]
        snap["owned_equips"] = {"9407850": 1}
        stats = run(snap, dict(cost=45, count=3, support_ce=9403520, diverse=True))["pruning"]
        self.assertEqual(stats["local_before"], stats["local_after"])

    def test_auto_support_never_moves_reserved_members(self):
        snap = roster("CN")
        snap["roster"] = snap["roster"][:8]
        snap["owned_equips"] = {}
        sid = snap["roster"][0]["servant_id"]
        settings = dict(locked=[1], position_only=True, support_ce=9403520,
                        cost=116, fixed_costs={"4": 5})
        slots = [dict(id=sid, form=0)] + [None]*5
        for team in run(snap, settings, slots=slots)["results"]:
            self.assertEqual(team["slots"][0]["id"], sid)
            self.assertEqual(team["slots"][3].get("support_type", "own"), "own")
            self.assertFalse(team["slots"][3].get("ce_id"))
            self.assertEqual(sum(g["score"] for g in team["per_run"]), team["score"])
