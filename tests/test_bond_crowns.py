"""Multiple free slots, class limits and compatibility with the legacy modes."""
import unittest
from unittest.mock import patch

import bond_planner as b
import test_bond_solver as fixtures
from bench_bond import run


class CrownTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        f = fixtures.SolverTests
        f.setUpClass()
        cls.ids, cls.meta, cls.support = f.ids, f.meta, f.support
        cls.snap = dict(f.snapshot, roster=[dict(row, class_id=i+1) for i,row in enumerate(f.rows)])
        pool = b.planning_effects(b.master_data("JP")[1])
        cls.cards = [int(key) for key in cls.snap["owned_equips"] if (int(key), True, False) in pool][:10]

    def price(self, sid):
        entry = self.meta["servant"][str(sid)]
        return entry["forms"].get("0", entry["cost"])

    def test_class_limits(self):
        roster = {i: {"class_id": i} for i in range(1,12)}
        def check(ids):
            return b.crown_roster(dict(multi_grand=True, grand_ids=ids), roster)
        self.assertEqual(len(check(list(range(1,10)))),9)
        for ids in ([1,1],[8,9,10],[99], [True]):
            with self.assertRaises(b.InputError):
                check(ids)
        roster[11]["class_id"] = 9
        with self.assertRaises(b.InputError):
            check([9,11])
        roster[11]["class_id"] = 1
        with self.assertRaises(b.InputError):
            check([1,11])

    def test_automatic_slots_with_all_paid_slots_reserved(self):
        ids = self.ids[:5]
        settings = dict(required_servants=ids, fixed_costs={str(i): 12 for i in range(1, 6)},
                        support_ce=self.support, cost=200, position_only=True)
        for mode, extra in (({}, 0), (dict(grand_battle=True), 1),
                            (dict(multi_grand=True, grand_ids=[ids[0], ids[1], self.ids[6]]), 2)):
            rules = settings | {"required_equips": self.cards[:extra]}
            snap = self.snap
            if mode.get("grand_battle"):
                snap = dict(snap, roster=[dict(r, class_id=1) for r in snap["roster"]])
            best = run(snap, rules, **mode)["results"][0]
            self.assertEqual(best["cost"], sum(map(self.price,ids)) + 60)
            self.assertFalse(any(s.get("ce_id") for s in best["slots"][:5]))
            self.assertEqual(sum(e["free_extra"] for e in best["equips"]), extra)
            if extra == 2:
                self.assertEqual({s["id"] for s in best["slots"][:5] if s.get("extra_ce_id")},set(ids[:2]))
            with self.assertRaises(b.InputError):
                run(snap, settings | {"required_equips": self.cards[:extra+1]}, **mode)

    def test_ten_cards_and_cost(self):
        ids = self.ids[:5]
        cost = sum(map(self.price, ids)) + sum(sorted(self.meta["equip"][str(c)]["cost"] for c in self.cards)[:5])
        settings = dict(cost=cost,count=5,required_servants=ids,required_equips=self.cards,
                        equip_count=10,support_ce=self.support)
        scenario = dict(multi_grand=True,grand_ids=ids,double_support=False)
        result = run(self.snap,settings,**scenario)
        team = result["results"][0]
        self.assertEqual(team["cost"],cost)
        self.assertEqual(sum(c["free_extra"] for c in team["equips"]),5)
        self.assertEqual(len(team["equips"]),11)
        self.assertEqual({s["id"] for s in team["slots"] if s.get("extra_ce_id")},set(ids))
        body = scenario | dict(slots=team["slots"],quest=dict(base=1000))
        self.assertEqual(sum(g["theoretical"] for g in b.simulate(body,self.snap)["per_run"]),team["score"])
        self.assertFalse(run(self.snap,settings | {"cost":cost-1},**scenario)["results"])
        with self.assertRaises(b.InputError):
            b.simulate(body | {"grand_ids":ids[:-1]},self.snap)
        with self.assertRaises(b.InputError):
            b.simulate(body | {"multi_grand":False},self.snap)

    def test_selected_crowns_and_solver_paths(self):
        a, c = self.ids[:2]
        settings = dict(count=2, cost=100, equip_count=4, required_equips=self.cards[:4],
                        support_ce=self.support, seconds=5)
        scenario = dict(multi_grand=True,grand_ids=[a,c],double_support=False)
        dp = run(self.snap,settings,**scenario)
        with patch('bond_recommend.solve_knapsack',return_value=([],False)):
            exact = run(self.snap,settings,**scenario)
            with patch('bond_recommend.solve_exact',return_value=(None,None,"unavailable")):
                beam = run(self.snap,settings,**scenario)
        self.assertEqual(exact["method"],"exact")
        for result in (dp,exact,beam):
            best = result["results"][0]
            self.assertEqual({g["id"] for g in best["per_run"]},{a,c})
            self.assertEqual(best["score"],dp["results"][0]["score"])
            self.assertEqual(best["cost"],dp["results"][0]["cost"])
        with self.assertRaises(b.InputError):
            run(self.snap,settings | {"excluded_servants":[a]},**scenario)

    def test_no_free_slot_for_bench(self):
        a, c = self.ids[:2]
        card = self.cards[4]
        settings = dict(count=1,cost=self.price(c),required_servants=[c],required_equips=[card],
                        equip_count=1,support_ce=self.support)
        scenario = dict(multi_grand=True,grand_ids=[a],double_support=False)
        self.assertFalse(run(self.snap,settings,**scenario)["results"])
        team = run(self.snap,settings,**(scenario | {"grand_ids":[c]}))["results"][0]
        self.assertEqual(team["cost"],self.price(c))
        self.assertEqual(team["slots"][0]["extra_ce_id"],card)

    def test_locked_grand_and_long(self):
        ids = self.ids[:2]
        settings = dict(count=2, equip_count=4, locked=[1], position_only=True, required_servants=ids,
                        required_equips=self.cards[:3], fixed_costs={"1":12},cost=100)
        scenario = dict(multi_grand=True,grand_ids=ids,slots=[dict(id=ids[0],form=0)]+[None]*5,
                        quest=dict(base=1000))
        body = dict(snapshot_id=1,scenario=scenario,filters=settings,plan=dict(mode="global",runs=4))
        with patch.object(b,"scenario_and_snapshot",return_value=(body,self.snap)):
            result = b.app.test_client().post("/api/long-plan",json=body)
        self.assertEqual(result.status_code,200)
        slots = result.get_json()["stages"][0]["slots"]
        self.assertFalse(slots[0].get("ce_id"))
        self.assertEqual(slots[0]["id"],ids[0])
        self.assertTrue(slots[0]["extra_ce_id"] and slots[1]["extra_ce_id"])
        self.assertTrue(next(s for s in slots if s and s.get("support_type") == "friend")["extra_ce_id"])
        with self.assertRaises(b.InputError):
            b.simulate(scenario | dict(slots=slots,double_support=False),self.snap)


if __name__ == "__main__":
    unittest.main()
