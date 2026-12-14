"""Check event timing using tiny, deterministic growth tables and the real payout engine."""
from copy import deepcopy
import unittest

import bond_planner as b
from bond_long import plan


class LongPlanTest(unittest.TestCase):
    def setUp(self):
        self.servants = {i: dict(name=str(i), bondGrowth=list(range(100, 1700, 100))) for i in (1,2,3)}
        self.roster = {i: dict(level=0, points=0, unlocked_cap=10) for i in self.servants}
        self.scenario = dict(slots=[None]*6, quest=dict(base=100), frontline=False)
        self.teams = [(1,), (2,)]
        self.cards = [1, 1]
        self.config = dict(mode="global", runs=4, changes=2, change_cards=True)

    def solve(self):
        original = deepcopy(self.roster)

        def candidates(scenario, filters, horizon):
            return [dict(slots=[{"id":i} for i in ids]+[None]*(6-len(ids)), cost=10,
                         equips=[dict(id=self.cards[j],support=False)])
                    for j,ids in enumerate(self.teams)
                    if set(filters["required_servants"]) <= set(ids)
                    and not set(filters["excluded_servants"]).intersection(ids)]

        def parse(body, snapshot):
            party = [dict(id=s["id"], name=str(s["id"]), support=False, index=k+3, effects=[],
                          event_rate=0, event_flat=20 if s["id"]==1 else 0)
                     for k,s in enumerate(body["slots"]) if s]
            return (party, {}, self.roster, self.servants, 100, 20, 60, body.get("teapots",0),
                    body.get("lanterns",0), body.get("great_lanterns",0))

        result = plan(dict(scenario=self.scenario, filters={}, plan=self.config), {},
                      candidates, parse, b.progress_state, b.active_band, b.integer, b.InputError)
        self.assertEqual(self.roster, original)
        start = 1
        for stage in result["stages"]:
            self.assertEqual(start, stage["start"])
            start = stage["end"]+1
        self.assertEqual(start, self.config["runs"]+1)
        self.assertEqual(result["credited"],sum(m["credited"] for m in result["members"]))
        return result

    def test_early_switch_and_fixed(self):
        self.roster[1].update(level=8,points=875)
        result = self.solve()
        self.assertEqual(result["credited"],420)
        self.assertEqual(result["changes"],1)
        self.assertEqual(result["baseline"],400)
        self.config.update(mode="fixed")
        self.assertEqual(self.solve()["credited"],400)

    def test_no_card_change_or_no_swaps(self):
        self.cards = [1,2]
        self.roster[1].update(level=7, points=760)
        self.config.update(change_cards=False)
        self.assertEqual(self.solve()["credited"],400)
        self.config.update(change_cards=True,changes=0)
        self.assertEqual(self.solve()["credited"],400)
        self.config.update(mode="auto",changes=1)
        self.assertEqual(self.solve()["credited"],440)

    def test_tea_and_unlock(self):
        self.teams = [(2,)]
        self.roster[2].update(level=9,points=999)
        self.scenario.update(teapots=1, goals=[dict(id=2,level=11)], lanterns=1)
        result = self.solve()
        self.assertEqual(result["credited"],101)
        self.assertEqual(result["theoretical"],500)
        self.assertEqual(result["goals"][0]["run"],2)
        self.assertEqual(result["lanterns"],1)
        self.assertEqual((result["ap"],result["seconds"]),(80,240))
        self.scenario.update(lanterns=0)
        blocked = self.solve()
        self.assertEqual(blocked["credited"],1)
        self.assertIsNone(blocked["goals"][0]["run"])

    def test_bond15_applies_next_run(self):
        self.teams = [(2,3)]
        self.roster[2].update(level=14, points=1400,unlocked_cap=15)
        self.scenario.update(great_lanterns=1,goals=[dict(id=2,level=16)])
        result = self.solve()
        self.assertEqual(result["credited"],200+100+3*125)
        self.assertEqual(result["great"],1)
        self.assertEqual(result["goals"][0]["run"],2)

    def test_goal_release(self):
        self.roster[1].update(level=8,points=880)
        self.scenario.update(goals=[dict(id=1,level=10)])
        result = self.solve()
        self.assertEqual(result["goals"][0]["run"],1)
        self.assertEqual(result["credited"],420)

    def test_invalid_runs(self):
        self.config.update(runs=0)
        with self.assertRaises(b.InputError):
            self.solve()


if __name__ == "__main__":
    unittest.main()
