"""Offline parity, persistence and counted roster regression checks."""
import sqlite3
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import bond_planner as b
import bond_precompute as cache
from bench_bond import run
from bench_full import roster
from bond_groups import RosterGroups


class PrecomputeTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        path = patch.object(cache, "PATH", Path(temp.name) / "test.sqlite3")
        path.start()
        self.addCleanup(path.stop)
        self.addCleanup(cache._memory.clear)

    def test_all_forms_reference_and_reload(self):
        for region in ("CN", "JP"):
            index = b.static_index(region)
            units, effects, _ = b.master_data(region)
            expected = {(x["servant_id"], int(f)) for x in b.demo_snapshot(region)["roster"] for f in x["forms"]}
            self.assertEqual(expected, set(index.forms))
            self.assertEqual([(ce, aid) for ce, aid, _ in cache.rules_for(effects)], index.keys)
            for key, vid in index.forms.items():
                sid, form = key
                traits = b.form_traits(units[sid], form, set())
                vector = {}
                for ce, aid in index.keys:
                    rate = flat = 0
                    for e, groups, partial in effects[ce, True, aid]:
                        if (any(b.matches(traits, g, require_all=True) for g in groups)
                                if groups else b.matches(traits, partial, require_all=False)):
                            rate += round(e["percent"]*10)
                            flat += e["flat_points"]
                    if rate or flat:
                        vector[ce, aid] = rate, flat
                self.assertEqual(index.vectors[vid], vector, key)
        cache._memory.clear()
        with patch.object(cache, "build", side_effect=AssertionError):
            for region in ("CN", "JP"):
                self.assertTrue(b.static_index(region).forms)

    def test_corrupt_and_failed_publication(self):
        reference = b.static_index("CN")
        cache._memory.clear()
        with sqlite3.connect(cache.PATH) as db:
            db.execute("UPDATE bond_vectors SET payload='[]' WHERE ordinal=0")
        db.close()
        self.assertEqual(b.static_index("CN").vectors, reference.vectors)
        cache._memory.clear()
        cache.PATH.write_bytes(b"invalid SQLite")
        with self.assertLogs(level="WARNING"):
            self.assertEqual(b.static_index("CN").forms, reference.forms)
        saved = cache.PATH.read_bytes()
        with patch.object(cache.os, "replace", side_effect=PermissionError), self.assertLogs(level="ERROR"):
            self.assertIsNone(b.static_index("JP"))
        self.assertEqual(cache.PATH.read_bytes(), saved)
        self.assertTrue(b.static_index("JP").forms)

    def test_conditional_traits_and_revision(self):
        units, effects, _ = b.master_data("CN")
        meta = b.formation_metadata("CN")
        dictionary = b.servant_dictionary("CN")
        original = b.static_index("CN")
        sid = 100100
        changed = dict(units)
        changed[sid] = dict(units[sid], traitAdd=[dict(eventId=0, condType="questClear", condId=91234,
                                                        limitCount=-1, trait=[2])])
        index = cache.get("CN", changed, effects, meta, dictionary)
        self.assertIsNot(index, original)
        self.assertIn((sid, 0), index.project(set(index.keys), set()))
        self.assertNotIn((sid, 0), index.project(set(index.keys), {91234}))
        self.assertIsNone(index.project({(-1, True)}, set()))
        self.assertEqual(b.static_index("CN").forms, original.forms)


class GroupTests(unittest.TestCase):
    def test_restore_forms_and_hints(self):
        keys = {(10, 0): "a", (10, 1): "b", (20, 2): "b", (20, 3): "a"}
        mapping = {10: {"a": 0, "b": 1}, 20: {"b": 2, "a": 3}}
        groups = RosterGroups([[10, 20]], 5, keys, mapping)
        self.assertEqual(groups.size(10), 2)
        self.assertEqual(list(groups.restore([(10, 0, True), (10, 1, False)])),
                         [(10, 0, True), (20, 2, False)])
        self.assertEqual(groups.hints([dict(id=10, form=0), dict(id=20, form=3)], 5)[10, 0, True], 2)

    def test_five_copies_all_solvers_and_fallback(self):
        snap = roster("JP")
        meta = b.formation_metadata("JP")["servant"]
        rows = [r for r in snap["roster"] if meta[str(r["servant_id"])]["cost"] == 12][:8]
        snap["roster"] = [dict(row, forms={str(i%3): "base"}, level=15, unlocked_cap=16)
                          for i, row in enumerate(rows)]
        snap["owned_equips"] = {}
        filters = dict(count=5, cost=60, equip_count=0, support_ce=9403520)
        slots = [None]*5 + [dict(id=0, support_type="friend")]
        dp = run(snap, filters, slots=slots)
        with patch.object(b, "static_index", return_value=None):
            fallback = run(snap, filters, slots=slots)
        with patch("bond_recommend.solve_knapsack", return_value=([], False)):
            exact = run(snap, filters, slots=slots)
            with patch("bond_recommend.solve_exact", return_value=(None, None, "unavailable")):
                beam = run(snap, filters, slots=slots)
        self.assertEqual(exact["method"], "exact")
        self.assertEqual(exact["proof"]["status"], "optimal")
        for result in (dp, exact, beam, fallback):
            self.assertEqual(result["pruning"]["groups"], 1)
            self.assertEqual(len(result["results"]), 5)
            for team in result["results"]:
                self.assertEqual(team["cost"], 60)
                self.assertEqual(len(set(g["id"] for g in team["per_run"])), 5)
                self.assertEqual(team["score"], dp["results"][0]["score"])
                b.parse_scenario(dict(slots=team["slots"], quest=dict(base=1000)), snap)

    def test_several_equivalent_crowns(self):
        snap = roster("CN")
        meta = b.formation_metadata("CN")["servant"]
        rows = [x for x in snap["roster"] if meta[str(x["servant_id"])]["cost"] == 12][:6]
        snap["roster"] = [dict(x, class_id=i+1, forms={"0":"base"}) for i, x in enumerate(rows)]
        # Only unconditional effects, so the selected crowns form one interchangeable class.
        effects = b.planning_effects(b.master_data("CN")[1])
        cards = [ce for (ce, mlb, aid), entries in effects.items() if mlb and not aid
                 and all(not gs and not p for _, gs, p in entries)][:2]
        self.assertEqual(len(cards), 2)
        snap["owned_equips"] = {str(ce):1 for ce in cards}
        settings = dict(count=2, cost=24, equip_count=4, required_equips=cards,
                        support_ce=9403520, fixed_costs={"1":0,"2":0})
        mode = dict(multi_grand=True, grand_ids=[x["servant_id"] for x in rows[:3]], double_support=False)
        dp = run(snap, settings, **mode)
        with patch("bond_recommend.solve_knapsack", return_value=([], False)):
            exact = run(snap, settings, **mode)
        for result in (dp, exact):
            self.assertEqual(result["pruning"]["groups"], 2)
            top = result["results"][0]
            self.assertEqual(top["cost"], 24)
            self.assertEqual(sum(bool(s and s.get("extra_ce_id")) for s in top["slots"]), 2)
            self.assertEqual(top["score"], dp["results"][0]["score"])
