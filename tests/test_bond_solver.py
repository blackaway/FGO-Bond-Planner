"""Small exhaustive checks against the planner's independent party evaluator."""
import unittest
from itertools import combinations
from unittest.mock import patch
from bench_bond import run
import bond_planner as b


class SolverTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        demo = b.demo_snapshot("JP")
        cls.meta = b.formation_metadata("JP")
        cls.rows = [dict(row, forms={"0": "base"}, class_id=1) for row in demo["roster"]
                    if str(row["servant_id"]) in cls.meta["servant"] and row["growth_max"] >= 10][:9]
        cls.ids = [r["servant_id"] for r in cls.rows]
        cls.snapshot = dict(demo, roster=cls.rows, owned_equips={
            str(k): 1 for k in demo["owned_equips"] if str(k) in cls.meta["equip"]})
        team = run(cls.snapshot, {"count": 1, "equip_count": 0})["results"][0]
        cls.support = next(slot["ce_id"] for slot in team["slots"] if slot and slot.get("support_type") == "friend")

    def test_exhaustive(self):
        # Enumerate every legal roster and one optional CE with fixed friend support.
        cards = list(self.snapshot["owned_equips"])[:3]
        snap = dict(self.snapshot, owned_equips={key: 1 for key in cards})
        for budget in (25, 45, 80):
            settings = dict(cost=budget, count=3, equip_count=1, support_ce=self.support)
            result = run(snap, settings, slots=[None]*5 + [{"id": 0, "support_type": "friend"}])
            expected = []
            for n in (1, 2, 3):
                for members in combinations(self.ids, n):
                    for ce in [0, *map(int, cards)]:
                        cost = sum(self.meta["servant"][str(i)]["forms"].get("0",
                                   self.meta["servant"][str(i)]["cost"]) for i in members)
                        if ce:
                            cost += self.meta["equip"][str(ce)]["cost"]
                        if cost > budget:
                            continue
                        team = [{"id": i, "form": 0} for i in members] + [None]*(5-n)
                        team[0]["ce_id"] = ce
                        team.append({"id": 0, "support_type": "friend", "ce_id": self.support})
                        party = b.parse_scenario({"quest": {"base": 1000}, "slots": team}, snap)[0]
                        gains = b.theoretical_band(party, {i: {"level": 0} for i in members}, 1000, False, True)
                        expected.append((sum(g["theoretical"] for g in gains), -cost))
            best = result["results"][0]
            self.assertEqual((best["score"], -best["cost"]), max(expected))
            self.assertEqual(result["proof"]["status"], "optimal")
            self.assertEqual(len(result["results"]), 5)

    def test_capacity_and_actual_settlement(self):
        sid = self.ids[0]
        cap = b.master_data("JP")[0][sid]["bondGrowth"][9]
        settings = dict(count=1, required_servants=[sid], equip_count=0)
        scores = []
        for points in (0, cap-1):
            snap = dict(self.snapshot, roster=[dict(self.rows[0], points=points, level=9, unlocked_cap=10)])
            team = run(snap, settings)["results"][0]
            scores.append(team["score"])
        self.assertEqual(scores[0], scores[1])
        party = b.parse_scenario({"quest": {"base": 1000}, "slots": team["slots"]}, snap)[0]
        state = {sid: {"points": cap-1, "cap_points": cap, "level": 9}}
        self.assertEqual(b.active_band(party, state, 1000, False, True)[0]["credited"], 1)

    def test_full_provider_and_locks(self):
        a, c = self.ids[:2]
        snap = dict(self.snapshot, roster=[dict(self.rows[0], level=15, unlocked_cap=15), self.rows[1]])
        settings = dict(count=2, locked=[1], position_only=True, required_servants=[a, c],
                        allow_capped_servants=[a], equip_count=0)
        slots = [{"id": a, "form": 0}] + [None]*4 + [{"id": 0, "support_type": "friend"}]
        enabled, disabled = [run(snap, settings, slots=slots, bond15=flag)["results"][0] for flag in (True, False)]
        self.assertEqual(enabled["slots"][0]["id"], a)
        self.assertEqual(enabled["per_run"][0]["score"], 0)
        self.assertEqual(enabled["score"] - disabled["score"], 300)

    def test_search_paths(self):
        settings = dict(count=3, equip_count=0, support_ce=self.support, seconds=5)
        base = run(self.snapshot, settings)["results"][0]
        with patch("bond_recommend.solve_knapsack", return_value=([], False)):
            exact = run(self.snapshot, settings)
            self.assertEqual(exact["proof"]["status"], "optimal")
            with patch("bond_recommend.solve_exact", return_value=(None, None, "unavailable")):
                beam = run(self.snapshot, settings)
        for result in (exact, beam):
            self.assertEqual(result["results"][0]["score"], base["score"])

    def test_fixed_cost_and_tea_cross_solver(self):
        settings = dict(count=4, equip_count=2, support_ce=self.support, seconds=5,
                        fixed_costs={"4": 12}, cost=65, required_servants=self.ids[:2])
        slots = [{"id": self.ids[0], "form": 0, "event_flat": 70, "event_rate": 130}] + [None]*5
        dp = run(self.snapshot, settings, teapots=1, slots=slots)
        with patch("bond_recommend.solve_knapsack", return_value=([], False)):
            exact = run(self.snapshot, settings, teapots=1, slots=slots)
        for result in (dp, exact):
            team = result["results"][0]
            self.assertTrue(team["slots"][3])
            self.assertFalse(team["slots"][3].get("ce_id"))
            self.assertEqual(team["score"], sum(g["score"] for g in team["per_run"]))
            self.assertEqual(result["proof"]["status"], "optimal")
        self.assertEqual(dp["results"][0]["score"], exact["results"][0]["score"])

    def test_diversity(self):
        teams = run(self.snapshot, dict(count=2, equip_count=0, diverse=True, loss=0, changes=2))["results"]
        self.assertGreater(len(teams), 1)
        for a, c in combinations(teams, 2):
            self.assertEqual(a["score"], c["score"])
            self.assertTrue({g["id"] for g in a["per_run"]}.isdisjoint(g["id"] for g in c["per_run"]))

    def equal_roster(self):
        # Use a fixed, unconditional support CE so no trait-based cards are selectable.
        rows = [row for row in self.rows if self.meta["servant"][str(row["servant_id"])]["cost"] == 12]
        self.assertGreaterEqual(len(rows), 6)
        return dict(self.snapshot, roster=rows), dict(count=1, equip_count=0, support_ce=9403520)

    def test_expand_equivalent_forms_and_keep_single_run_score(self):
        snap, settings = self.equal_roster()
        snap["roster"] = [dict(row, forms={str(i % 3): "form"}, points=i * 100)
                          for i, row in enumerate(snap["roster"])]
        result = run(snap, settings)
        self.assertEqual(result["pruning"]["compressed"], len(snap["roster"])-1)
        teams = result["results"]
        self.assertEqual(len(teams), 5)
        self.assertEqual(len({team["per_run"][0]["id"] for team in teams}), 5)
        self.assertEqual(len({(team["score"], team["cost"]) for team in teams}), 1)
        for team in teams:
            gain = team["per_run"][0]
            self.assertTrue(gain["replaceable"])
            swaps = gain["replacements"]
            self.assertEqual({x["id"] for x in swaps}, {r["servant_id"] for r in snap["roster"]}-{gain["id"]})
            for x in swaps:
                self.assertIn(str(x["form"]), next(r["forms"] for r in snap["roster"] if r["servant_id"] == x["id"]))
            party = b.parse_scenario({"quest": {"base": 1000}, "slots": team["slots"]}, snap)[0]
            self.assertIn(gain["id"], {row["id"] for row in party if not row["support"]})

    def test_equivalence_protects_locks_requirements_and_limits(self):
        snap, settings = self.equal_roster()
        ids = [row["servant_id"] for row in snap["roster"]]
        settings.update(count=3, locked=[1], position_only=True, required_servants=[ids[1]])
        slots = [{"id": ids[0], "form": 0}] + [None]*5
        for remaining in (1, 2):
            settings["excluded_servants"] = ids[2+remaining:]
            results = run(snap, settings, slots=slots)["results"]
            self.assertEqual(len(results[0]["per_run"]), 3)
            for team in results:
                selected = {g["id"]: g.get("replaceable", False) for g in team["per_run"]}
                self.assertFalse(selected[ids[0]])
                self.assertFalse(selected[ids[1]])
                self.assertEqual(sum(selected.values()), int(len(selected) == 3 and remaining == 2))
        settings = dict(count=2, equip_count=0, support_ce=9403520, diverse=True, changes=2, loss=0)
        teams = run(snap, settings)["results"]
        self.assertEqual(len(teams), len(ids)//2)
        self.assertEqual(len({g["id"] for t in teams for g in t["per_run"]}), len(teams)*2)
        all_used = run(dict(snap, roster=snap["roster"][:2]), settings)["results"][0]
        self.assertFalse(any(g.get("replaceable") for g in all_used["per_run"]))

    def test_equivalence_is_single_run_only(self):
        snap, settings = self.equal_roster()
        sid = snap["roster"][0]["servant_id"]
        slots = [{"id": sid, "event_flat": 100}] + [None]*5
        best = run(snap, settings, slots=slots)["results"][0]
        self.assertEqual(best["per_run"][0]["id"], sid)
        self.assertFalse(best["per_run"][0].get("replaceable"))
        result = b.recommend({"scenario": {"slots": [None]*6, "quest": {"base": 1000}}, "filters": settings},
                             snap, self.meta, b.parse_scenario, b.theoretical_band, b.bond15_overrides,
                             b.integer, b.InputError, b.master_data("JP")[1], horizon=(100, {}))
        self.assertEqual(result["pruning"]["compressed"], 0)
        self.assertFalse(any("replaceable" in g for t in result["results"] for g in t["per_run"]))

    def test_support_rows_and_proof(self):
        snap, filters = self.equal_roster()
        for count, score in [(1, 1426), (2, 2852)]:
            result = run(snap, filters | {"count": count})
            self.assertEqual(result["results"][0]["score"], score)
            self.assertEqual(result["proof"]["upper_bound"], score)
        ids = [row["servant_id"] for row in snap["roster"][:5]]
        settings = filters | dict(count=5, locked=[4], position_only=True, required_servants=ids)
        slots = [None]*6
        slots[3] = {"id": ids[0], "form": 0, "event_rate": 1000}
        auto = run(snap, settings, slots=slots)
        slots[5] = {"id": 0, "support_type": "friend"}
        rear = run(snap, settings, slots=slots)
        self.assertEqual(rear["results"][0]["score"], 7440)
        self.assertEqual(auto["results"][0]["score"], 7480)
        self.assertEqual(auto["proof"], dict(status="optimal", upper_bound=7480, absolute_gap=0))
        self.assertTrue(all(t["slots"][5]["id"] == 0 for t in rear["results"]))
        self.assertTrue(all(t["slots"][3]["id"] == ids[0] for t in auto["results"]))
        self.assertEqual(auto["results"][0]["slots"][2]["id"], 0)
        self.assertEqual(auto["results"][0]["cost"], 60)

    def test_position_swaps_do_not_fill_recommendations(self):
        snap, filters = self.equal_roster()
        ids = [r["servant_id"] for r in snap["roster"][:5]]
        for diverse in (False, True):
            settings = dict(filters, count=5, diverse=diverse, changes=0, required_servants=ids)
            for slots in ([None]*6, [None]*2+[dict(id=0, support_type="friend")]+[None]*3):
                teams = run(snap, settings, slots=slots)["results"]
                self.assertEqual(len(teams), 1)
            teams = run(snap, dict(settings, required_servants=[]))["results"]
            self.assertEqual(len(teams), 5)
            self.assertEqual(len({frozenset(g["id"] for g in t["per_run"]) for t in teams}), 5)

    def test_support_respects_reserved_seats_and_mandatory_frontline(self):
        snap, filters = self.equal_roster()
        reserved = dict(filters, count=3, equip_count=3, fixed_costs={"1": 0, "2": 0, "3": 0})
        team = run(snap, reserved)["results"][0]
        self.assertEqual(team["slots"][5]["support_type"], "friend")
        reserved["fixed_costs"] = {"4": 0, "5": 0, "6": 0}
        team = run(snap, reserved)["results"][0]
        self.assertEqual(team["slots"][2]["support_type"], "friend")
        result = run(snap, filters, frontline=False)
        self.assertEqual(result["results"][0]["score"], 1426)
        self.assertEqual(result["proof"]["status"], "optimal")

    def test_global_proof(self):
        from bond_recommend import _global_proof
        won = dict(status="optimal", upper_bound=7480)
        unknown = dict(status="unresolved", upper_bound=None)
        empty = dict(status="infeasible", upper_bound=None)
        self.assertEqual(_global_proof([won, unknown], 7480)["status"], "unresolved")
        self.assertEqual(_global_proof([won, empty], 7480)["status"], "optimal")
        self.assertEqual(_global_proof([empty, empty], None)["status"], "infeasible")
        self.assertEqual(_global_proof([empty, unknown], None)["status"], "unresolved")
        other = dict(status="bounded", upper_bound=7600)
        self.assertEqual(_global_proof([won, other], 7480),
                         dict(status="bounded", upper_bound=7600, absolute_gap=120))

    def test_cross_block_expansion(self):
        snap = b.demo_snapshot("JP")
        snap["roster"] = [dict(r, forms={"0": "base"}, class_id=1) for r in snap["roster"]
                          if self.meta["servant"].get(str(r["servant_id"]), {}).get("cost") == 12][:9]
        settings = dict(count=3, equip_count=0, support_ce=9403520, diverse=True, loss=0, changes=2)
        teams = run(snap, settings)["results"]
        self.assertEqual(len(teams), 5)
        for t in teams:
            self.assertEqual((t["score"], t["cost"]), (4140, 36))
        for first, second in combinations(teams, 2):
            common = {g["id"] for g in first["per_run"]} & {g["id"] for g in second["per_run"]}
            self.assertLessEqual(len(common), 1)

    def test_diversity_can_undo_greedy_choice(self):
        from bond_recommend import _pick_teams
        # The disjoint second choice blocks two of four mutually compatible alternatives.
        sets = ["abc", "def", "ade", "bdf", "ceg", "afg"]
        teams = [dict(score=100, slots=[dict(id=sid) for sid in ids]) for ids in sets]
        picked = _pick_teams(teams, dict(diverse=True, changes=2))
        self.assertEqual(picked, [teams[0], *teams[2:]])

    def test_random_small_teams_against_enumeration(self):
        from random import Random
        rng = Random(7129)
        cards = list(self.snapshot["owned_equips"])[:3]
        for case in range(24):
            rows = rng.sample(self.rows, 5)
            ids = [r["servant_id"] for r in rows]
            ce = int(rng.choice(cards))
            snap = dict(self.snapshot, roster=rows, owned_equips={str(ce): 1})
            budget = rng.randint(22, 90)
            count = rng.randint(1, 5)
            base = rng.randint(100, 2000)
            bonuses = {sid: rng.choice((0, 0, 200, 1000)) for sid in ids}
            party = [{"id": sid, "event_rate": bonuses[sid]} for sid in ids] + [None]
            settings = dict(cost=budget, count=count, equip_count=1, support_ce=self.support)
            result = run(snap, settings, slots=party, quest={"base": base})
            expected = (0, 0)
            for size in range(1, count+1):
                for team in combinations(ids, size):
                    price = sum(self.meta["servant"][str(i)]["forms"].get("0",
                                self.meta["servant"][str(i)]["cost"]) for i in team)
                    if price > budget:
                        continue
                    for friend in (2, 5):
                        free_front = 3 - (friend == 2)
                        for nfront in range(max(0, size-(5-free_front)), min(size, free_front)+1):
                            for front in combinations(team, nfront):
                                order = list(front) + [sid for sid in team if sid not in front]
                                indices = [i for i in range(3) if i != friend][:nfront]
                                indices += [i for i in range(3, 6) if i != friend][:size-nfront]
                                slots = [None]*6
                                slots[friend] = dict(id=0, support_type="friend", ce_id=self.support)
                                for index, sid in zip(indices, order):
                                    slots[index] = dict(id=sid, form=0, event_rate=bonuses[sid])
                                for card in (0, ce):
                                    cost = price + (self.meta["equip"][str(ce)]["cost"] if card else 0)
                                    if cost > budget:
                                        continue
                                    slots[indices[0]]["ce_id"] = card
                                    body = {"quest": {"base": base}, "slots": slots}
                                    gains = b.simulate(body, snap)["per_run"]
                                    expected = max(expected, (sum(g["theoretical"] for g in gains), -cost))
            with self.subTest(case=case, count=count, budget=budget):
                best = result["results"][0]
                self.assertEqual((best["score"], -best["cost"]), expected)
                self.assertEqual(result["proof"]["upper_bound"], expected[0])

    def test_grand_and_fixed(self):
        ce = int(next(iter(self.snapshot["owned_equips"])))
        best = run(self.snapshot, dict(grand_battle=True, required_equips=[ce], count=2,
                                       equip_count=2, fixed_costs={"1": 12}))["results"][0]
        self.assertFalse(best["slots"][0].get("ce_id"))
        self.assertTrue(any(e["free_extra"] and e["id"] == ce for e in best["equips"]))
        self.assertEqual(sum(e["support"] for e in best["equips"]), 2)


if __name__ == "__main__":
    unittest.main()
