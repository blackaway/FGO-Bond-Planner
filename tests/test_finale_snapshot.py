"""Run against the pinned local CN finale snapshot. No account exports are committed."""
import hashlib
from pathlib import Path
import sqlite3
import tempfile
import unittest

import bond_planner as b

DIGEST = "d237ec1e05e0fe598f8a7b4ffd23f657d4a9977d0d4826d5dd7db962f8edbbd3"


class FinaleSnapshot(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = Path(__file__).resolve().parents[1] / "bond-planner.sqlite3"
        if not path.is_file():
            raise unittest.SkipTest("缺少本机国服快照")
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        copy = Path(tmp.name)/"planning.db"
        from contextlib import closing
        with closing(sqlite3.connect(path.as_uri()+"?mode=ro", uri=True)) as db:
            row = db.execute("SELECT payload FROM snapshots WHERE id=3").fetchone()
            if not row or hashlib.sha256(row[0].encode()).hexdigest() != DIGEST:
                raise unittest.SkipTest("本机快照与基准不符")
            with closing(sqlite3.connect(copy)) as dest:
                db.backup(dest)
        cls.addClassCleanup(b.app.config.update, DATABASE=b.app.config["DATABASE"], TESTING=b.app.testing)
        b.app.config.update(DATABASE=copy, TESTING=True)
        cls.snapshot = b.snapshot_row(3)
        cls.client = b.app.test_client()
        cls.free = [r["servant_id"] for r in cls.snapshot["roster"] if not r["at_cap"] and (r["remaining_to_10"] or 0)>150000]
        cls.full = [r for r in cls.snapshot["roster"] if r["at_cap"] and r["level"]<15]

    def simulate(self, runs, *, queue=None, goals=None, templates=None, **kw):
        s = dict(multi_grand=True, grand_ids=self.snapshot["settings"]["crowns"],
                 quest=dict(base=5436, ap=40), goals=goals or [])
        plan = dict(runs=runs, mode="queue" if queue else "schedule", queue=queue, templates=templates, **kw)
        res = self.client.post("/api/long-plan",json=dict(snapshot_id=3, scenario=s, plan=plan))
        r = res.get_json()
        self.assertEqual(res.status_code, 200, r.get("error"))
        self.assertEqual(r["runs"]*27, r["ap"])
        self.assertEqual(sum(m["credited"] for m in r["members"]), r["credited"])
        count = 0
        for step in r["stages"]:
            self.assertEqual(count+1, step["start"])
            count = step["end"]
            self.assertLessEqual(step["cost"], 116)
        self.assertEqual(count, r["runs"])
        return r

    @staticmethod
    def row(ids, runs=1, job=1):
        return dict(job=job, runs=runs, slots=[dict(id=i) for i in ids]+[None]*(6-len(ids)))

    def test_ledger(self):
        a,b,c = self.free[:3]
        result = self.simulate(5, queue=[self.row([a,b],2), self.row([a,c],3)])
        self.assertEqual(result["runs"],5)
        self.assertEqual({m["id"]:m["appearances"] for m in result["members"]},{a:5,b:2,c:3})
        self.assertEqual(result["changes"],1)

    def test_lantern_permissions(self):
        ids=[r["servant_id"] for r in self.full[:6]]
        goals=[dict(id=r["servant_id"],level=r["level"]+1) for r in self.full[:6]]
        queue=[self.row([sid]) for sid in ids]
        self.assertEqual(self.simulate(6,queue=queue)["runs"],0)
        limited=self.simulate(6,queue=queue,goals=goals)
        self.assertEqual((limited["runs"],limited["lanterns"]),(5,5))
        future=self.simulate(6,queue=queue,goals=goals,shortage="future")
        self.assertEqual((future["runs"],future["shortage"]),(6,1))
        self.assertIn("缺少",future["stages"][-1]["unlocks"][-1])

    def test_quests(self):
        def template(job,sid):
            return dict(job=job,slots=[None]*6,filters=dict(cost=116,required_servants=[sid]))
        blocked = self.full[0]["servant_id"]
        a,b=self.free[:2]
        teams=[template(1,a),template(28,blocked),template(28,b)]
        goals=[dict(id=sid,level=10) for sid in self.free[2:15]]
        result=self.simulate(5,templates=teams,goals=goals,enabled=[28],strict=True)
        self.assertEqual(result["runs"],5)
        for step in result["stages"]:
            self.assertEqual(step["job"],28)
            ids={m["id"] for m in step["members"]}
            self.assertIn(b,ids)
            self.assertTrue(ids <= {b,*self.free[2:15]})
        self.assertTrue(result["warnings"])

    def test_replay(self):
        result=self.simulate(100,templates=[dict(slots=[None]*6,filters=dict(cost=116))])
        self.assertEqual(result["runs"],100)
        queue=[dict(job=1,runs=x["end"]-x["start"]+1,slots=x["slots"],fixed_costs=x["fixed_costs"])
               for x in result["stages"]]
        replay=self.simulate(100,queue=queue)
        for key in ("runs","credited","theoretical","members"):
            self.assertEqual(result[key],replay[key])

    def test_strict_permissions(self):
        goals=[dict(id=r["servant_id"],level=r["level"]+1) for r in self.full[:8]]
        r=self.simulate(10,goals=goals,strict=True,templates=[dict(slots=[None]*6,filters=dict(cost=116))])
        self.assertEqual((r["runs"],r["lanterns"],len(r["members"])),(10,5,5))

    def test_local_strategy(self):
        r=self.simulate(100,strategy="local",templates=[dict(slots=[None]*6,filters=dict(cost=116))])
        self.assertEqual(r["runs"],100)
        for a,c in zip(r["stages"],r["stages"][1:]):
            old={m["id"] for m in a["members"]}
            new={m["id"] for m in c["members"]}
            self.assertGreaterEqual(len(old & new),3)

    def test_cn_cap_even_with_future_inventory(self):
        full = next(r for r in self.snapshot["roster"] if r["level"] == 15)
        sid = full["servant_id"]
        result = self.simulate(1, queue=[self.row([sid,self.free[0]])], shortage="future")
        self.assertEqual((result["great"],result["great_shortage"]), (0,0))
        self.assertEqual(next(m["credited"] for m in result["members"] if m["id"]==sid),0)
        res = self.client.post("/api/long-plan", json=dict(snapshot_id=3,
            scenario=dict(quest=dict(base=5436), great_lanterns=10, goals=[dict(id=sid,level=16)]),
            plan=dict(mode="queue", runs=1, shortage="future", queue=[self.row([sid])])))
        self.assertEqual(res.status_code,400)

    def test_saved_route(self):
        value=[dict(name="测试",plan=dict(mode="queue",queue=[self.row(self.free[:2])]),scenario=dict(snapshot_id=3))]
        r=self.client.post("/api/settings/routes",json=dict(snapshot_id=3,region="CN",value=value))
        self.assertEqual(r.status_code,200)
        self.assertEqual(b.snapshot_row(3)["settings"]["routes"],value)
