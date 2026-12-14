"""Desktop HTTP contracts. All writes use disposable demo accounts."""
import json
import tempfile
import unittest
from pathlib import Path
from threading import Event, Thread
from unittest.mock import patch
from uuid import uuid4

import bond_planner as b
from bond_jobs import checkpoint


class DesktopTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        config = patch.dict(b.app.config, DATABASE=Path(tmp.name) / "demo.sqlite3", TESTING=True)
        config.start()
        self.addCleanup(config.stop)
        self.client = b.app.test_client()
        state = self.client.get("/api/users").get_json()
        self.user = state["selected_user_id"]
        self.snapshot = state["snapshot"]
        self.scenario = {"slots": [None]*6, "quest": {"base": 855, "ap": 40, "seconds": 45},
                         "snapshot_id": self.snapshot["id"], "goals": []}

    def post(self, url, data):
        response = self.client.post("/api/" + url, json=data)
        self.assertTrue(response.status_code in (200, 201), response.data[:300])
        return response.get_json()

    def test_four_extra_crowns_jp(self):
        owned = {r["class_id"]: r["servant_id"] for r in self.snapshot["roster"]}
        ids = [owned[j] for j in range(1, 8)] + [owned[j] for j in sorted(owned) if j > 7][:5]
        self.assertEqual(len(ids), 12)
        roster = {r["servant_id"]: r for r in self.snapshot["roster"]}
        settings = dict(self.scenario, region="JP", value=ids[:11])
        self.post("settings/crowns", settings)
        self.assertEqual(self.client.get("/api/users").get_json()["snapshot"]["settings"]["crowns"], ids[:11])
        self.assertEqual(self.client.post("/api/settings/crowns", json=dict(settings,value=ids)).status_code,400)
        picks = dict(multi_grand=True, grand_ids=ids[:11])
        b.parse_scenario(dict(self.scenario, **picks), self.snapshot)
        with self.assertRaises(b.InputError):
            b.crown_roster(picks, roster, "CN")
        with self.assertRaises(b.InputError):
            b.crown_roster(dict(picks, grand_ids=ids[7:10]), roster, "CN")
        tables = {"userSvtGrand": [{"svtId": sid} for sid in ids[:11]]}
        self.assertEqual(b.imported_crowns(tables, self.snapshot), ids[:11])
        self.assertIsNone(b.imported_crowns(tables, dict(self.snapshot, region="CN")))

    def test_sync_crowns_from_capture(self):
        user = self.post("users", {"name":"capture"})["selected_user_id"]
        by_class = {r["class_id"]:r["servant_id"] for r in self.snapshot["roster"]}
        a, b_id = by_class[1], by_class[11]
        tables = {"userSvt":[{"id":123,"svtId":a}], "userSvtStorage":[{"id":"234","svtId":b_id}],
                  "userSvtCollection":[{"svtId":a},{"svtId":b_id}],
                  "userSvtGrand":[{"userSvtId":"123"},{"userSvtId":234},{"userSvtId":0}]}
        def load():
            return self.post("imports?user_id="+str(user), {"region":"JP","cache":{"replaced":tables}})
        snap = load()
        self.assertEqual(snap["settings"]["crowns"], [a,b_id])
        self.assertTrue(snap["crowns_imported"])
        del tables["userSvtGrand"]
        self.assertEqual(load()["settings"]["crowns"], [a,b_id])
        tables["userSvtGrand"] = [{"userSvtId":9999}]
        self.assertFalse(load()["crowns_imported"])
        self.assertEqual(load()["settings"]["crowns"], [a,b_id])
        tables["userSvtGrand"] = []
        self.assertEqual(load()["settings"]["crowns"], [])

    def test_update_report_and_rollback(self):
        u = b.updates
        base = {"servants":[{"id":1,"costumes":{},"traits":[2]}],"equips":[]}
        unit = base["servants"][0]
        changed = {"servants":[unit | {"traits":[3],"costumes":{"10":{"id":10}}},
                               {"id":2,"costumes":{}}],"equips":[]}
        self.assertEqual(u._changes(base,changed),dict(servants=1,equips=0,effects=0,forms=1,traits=1))
        event = {"eventId":1,"trait":[{"id":3}]}
        self.assertEqual(u._changes(base,base | {"servants":[unit | {"traitAdd":[event]}]})["traits"],0)
        with tempfile.TemporaryDirectory() as td, patch.object(u,"UPDATE_FILE",Path(td)/"test.json"):
            previous = {"schema":1,"updated_at":"old","regions":{}}
            for region in u.REGIONS:
                master = u.read_json(u.DATA/(region+".json"))
                row = master["servants"][0]
                ce = next(c for c in master["equips"] if list(u.bonus_effects([c])))
                previous["regions"][region] = {"master":{"servants":[row],"equips":[ce]},
                    "servant_rows":{str(row["id"]):{}},
                    "metadata":{"servant":{str(row["id"]):{}},"equip":{str(ce["id"]):{}}}}
            u._write(u.UPDATE_FILE.with_suffix(".previous.json"),previous)
            u.UPDATE_FILE.write_text("{",encoding="utf8")
            self.assertEqual(u._load()["updated_at"],"old")
            with patch.object(u.os,"replace",side_effect=OSError("failed")):
                with self.assertRaises(OSError):
                    u._write(u.UPDATE_FILE, previous)
            self.assertEqual(u._load()["updated_at"],"old")
        response = self.client.get("/api/game-data/view?region="+self.snapshot["region"]).get_json()
        self.assertEqual(response["state"]["snapshot"]["id"],self.snapshot["id"])
        self.assertTrue(response["servants"] and response["equips"])

    def test_mash_finale(self):
        other = next(r["servant_id"] for r in self.snapshot["roster"] if r["servant_id"]!=800100)
        def preview(form, finale, support=False):
            mash = {"id":800100,"form":form,"support_type":"friend" if support else "own"}
            return self.post("preview",self.scenario | {"multi_grand":finale,"bond15":False,
                "quest":{"base":1000},"slots":[{"id":other},None,None,mash,None,None]})
        self.assertEqual(preview(0,False)["costs"][3],0)
        self.assertEqual(preview(800190,False)["costs"][3],16)
        result = preview(0,True)
        self.assertEqual(result["costs"][3],16)
        self.assertEqual([g["theoretical"] for g in result["per_run"]],[1440,1200])
        self.assertEqual(preview(0,True,True)["per_run"][0]["theoretical"],1200)
        request = {"snapshot_id":self.snapshot["id"],"scenario":self.scenario | {"multi_grand":True},
                   "filters":{"required_servants":[800100],"required_forms":{"800100":0},"seconds":1}}
        team = self.post("recommendations",request)["results"][0]
        self.assertIn(next(r["form"] for r in team["slots"] if r and r["id"]==800100),b.MASH_FIVE)
        actual = self.post("preview",request["scenario"] | {"slots":team["slots"]})
        self.assertEqual(actual["cost"],team["cost"])
        self.assertEqual(sum(g["theoretical"] for g in actual["per_run"]),team["score"])

    def test_grand_class_groups(self):
        roster = {r["servant_id"]:r["class_id"] for r in self.snapshot["roster"]}
        by_job = {job:sid for sid,job in roster.items()}
        for group, jobs in {**{i:[i] for i in range(1,8)}, 9:[9,11,23,8], 10:[10,25,28,33]}.items():
            sc = self.scenario | dict(grand_battle=True, grand_class=group)
            slots = [{"id":by_job[j]} for j in jobs]
            self.post("preview",sc | dict(slots=slots+[None]*(6-len(slots))))
            wrong = by_job[2 if group==1 else 1]
            for kind in ("own","friend","guest"):
                bad = sc | dict(slots=[dict(id=wrong,support_type=kind)]+[None]*5)
                self.assertEqual(self.client.post("/api/preview",json=bad).status_code,400)
            req = dict(snapshot_id=sc["snapshot_id"],scenario=sc,filters=dict(seconds=1))
            if group in (1,9,10):
                teams = self.post("recommendations",req)["results"]
                self.assertTrue(teams)
                for team in teams:
                    self.assertTrue(all(roster[r["id"]] in jobs for r in team["slots"] if r and r.get("id")))
            req["filters"]["required_servants"]=[wrong]
            self.assertEqual(self.client.post("/api/recommendations",json=req).status_code,400)

    def test_crown_owner_and_budget_swaps(self):
        rows = [r for r in self.snapshot["roster"] if r["class_id"] == 7]
        crown = rows[0]["servant_id"]
        sc = self.scenario | dict(grand_battle=True,grand_class=7,grand_ids=[crown],
                                  slots=[dict(id=crown),dict(id=0,support_type="friend")]+[None]*4)
        filters = dict(cost=116,seconds=1,locked=[1],position_only=True,required_servants=[crown],
                       fixed_costs={str(i):0 for i in (1,3,4,5,6)}, support_ce=9403520)
        req = dict(snapshot_id=sc["snapshot_id"],scenario=sc,filters=filters)
        first = self.post("recommendations",req)
        teams = first["results"]
        self.assertTrue(teams)
        again = self.client.post("/api/recommendations", json=req)
        self.assertEqual(again.headers.get("X-Solver-Cache"), "hit")
        self.assertEqual(again.get_json(), first)
        smaller = self.post("recommendations", req | {"filters":filters | {"cost":115}})
        self.assertGreater(smaller["pruning"]["history_hits"], 0)
        self.assertTrue(all(team["cost"] <= 115 for team in smaller["results"]))
        changed = self.client.post("/api/recommendations", json=req | {"filters":filters | {"cost":-1}})
        self.assertEqual(changed.status_code, 400)
        for team in teams:
            own = [s for s in team["slots"] if s and s.get("support_type","own")=="own"]
            self.assertEqual([s["id"] for s in own if s.get("grand")],[crown])
            self.assertEqual([s["id"] for s in own if s.get("extra_ce_id")],[crown])
            self.assertFalse(next(g for g in team["per_run"] if g["id"]==crown)["replaceable"])
        best = teams[0]
        swaps = [(g["id"], o) for g in best["per_run"] for o in g["replacements"] if o["cost"]>best["cost"]]
        self.assertTrue(swaps)
        old, other = swaps[0]
        slots = [s | dict(id=other["id"], form=other["form"]) if s and s["id"]==old else s for s in best["slots"]]
        replay = self.post("preview",sc | dict(slots=slots,fixed_costs=filters["fixed_costs"]))
        self.assertEqual(replay["cost"],other["cost"])
        self.assertLessEqual(other["cost"],116)
        self.assertEqual(sum(g["theoretical"] for g in replay["per_run"]),best["score"])
        invalid = [s | dict(grand=s["id"]==other["id"],extra_ce_id=0)
                   if s and s.get("support_type","own")=="own" else s for s in slots]
        self.assertEqual(self.client.post("/api/preview",json=sc | dict(slots=invalid)).status_code,400)

    def test_reserved_support(self):
        for mode in ({},{"grand_battle":True},{"multi_grand":True},{"multi_grand":True,"double_support":False}):
            scenario = self.scenario | mode | {"slots":[{"id":0,"support_type":"friend"}]+[None]*5}
            fixed = {"1":99, "2":12}
            request = {"snapshot_id":scenario["snapshot_id"],"scenario":scenario,
                       "filters":{"fixed_costs":fixed,"position_only":True,"seconds":1}}
            results = self.post("recommendations",request)["results"]
            self.assertTrue(results)
            for team in results:
                aid = team["slots"][0]
                self.assertFalse(aid.get("ce_id"))
                self.assertEqual(bool(aid.get("extra_ce_id")), bool(mode) and mode.get("double_support",True))
                self.assertFalse(team["slots"][1].get("ce_id"))
            team = results[0]
            applied = scenario | {"slots":team["slots"], "fixed_costs":fixed}
            preview = self.post("preview",applied)
            self.assertEqual(preview["costs"][0],0)
            self.assertEqual(preview["cost"],team["cost"])
            self.assertEqual(sum(g["theoretical"] for g in self.post("calculate",applied)["per_run"]),team["score"])
        request["filters"]["support_ce"] = 9407850
        self.assertEqual(self.client.post("/api/recommendations",json=request).status_code,400)

    def test_all_six_reserved_in_long_plan(self):
        scenario = self.scenario | {"slots":[{"id":0,"support_type":"friend"}]+[None]*5}
        fixed = {str(i):12 for i in range(1,7)}
        request = {"snapshot_id":scenario["snapshot_id"], "scenario":scenario,
                   "filters":{"fixed_costs":fixed,"position_only":True,"seconds":1},
                   "plan":{"runs":100,"mode":"auto"}}
        stages = self.post("long-plan",request)["stages"]
        self.assertTrue(stages)
        for stage in stages:
            self.assertEqual(stage["slots"][0]["support_type"],"friend")
            self.assertTrue(all(slot and not slot.get("ce_id") for slot in stage["slots"]))
            body = scenario | {"slots":stage["slots"], "fixed_costs":fixed}
            self.assertEqual(self.post("preview",body)["cost"],stage["cost"])

    def test_no_pure_two_and_half(self):
        excluded = {9406010,9406200,9406740}
        for region in ("CN","JP"):
            cards = self.client.get("/api/equips?region="+region).get_json()
            self.assertFalse(excluded.intersection(c["id"] for c in cards))
            tea = next(c for c in cards if c["name"]=="迦勒底午茶时光")
            self.assertEqual((tea["bonus"],tea["aid_bonus"]),("全体+5%","全体+15%"))
        request = {"snapshot_id":self.snapshot["id"],"scenario":self.scenario,
                   "filters":{"required_equips":[9406010]}}
        self.assertEqual(self.client.post("/api/recommendations",json=request).status_code,400)

    def test_desktop_catalog_and_region_switch(self):
        for region in ("CN", "JP"):
            state = self.post(f"users/{self.user}/demo-region", {"region": region})
            self.assertEqual(state["snapshot"]["region"], region)
            servant = state["snapshot"]["roster"][0]
            self.assertIn("form_bond_equips", servant)
            self.assertIn("current_threshold", servant)
            equips = self.client.get("/api/equips?region=" + region).get_json()
            self.assertTrue(equips)
            self.assertTrue(all({"cost", "bond_effect", "bonus", "aid_bonus"} <= ce.keys() for ce in equips))

    def test_search_preview_settlement_and_plans(self):
        filters = {"position_only": True, "seconds": 1, "equip_count": 1, "fixed_costs": {"1": 12}}
        request = {"scenario": self.scenario, "snapshot_id": self.snapshot["id"], "filters": filters}
        job = str(uuid4())
        data = self.post("recommendations?job=" + job, request)
        self.assertFalse(self.client.get("/api/jobs/" + job).json["active"])
        self.assertEqual(len(data["results"]), 5)
        team = data["results"][0]
        scenario = self.scenario | {"slots": team["slots"], "fixed_costs": filters["fixed_costs"]}
        preview = self.post("preview", scenario | {"compare_slot": 1})
        self.assertEqual(preview["cost"], team["cost"])
        result = self.post("calculate", scenario)
        self.assertEqual(team["score"], sum(g["theoretical"] for g in result["per_run"]))
        self.assertEqual(result["per_run"], preview["per_run"])
        saved = self.post("plans", scenario | {"name": "test"})
        url = f"plans/{saved['id']}"
        self.post(url + "/edit", {"name": "updated"})
        loaded = self.client.get("/api/" + url).json
        self.assertEqual(loaded["name"], "updated")
        self.assertEqual(loaded["result"], result)
        self.post(url + "/edit", {"action": "delete"})
        self.assertEqual(self.client.get("/api/plans").json, [])

    def test_cancel_and_cleanup(self):
        ready, resume = Event(), Event()
        job = str(uuid4())
        results = []

        def wait_for_cancel(*args, **kwargs):
            ready.set()
            resume.wait(5)
            checkpoint()

        def request():
            with b.app.test_client() as client:
                results.append(client.post("/api/recommendations?job=" + job, json=self.scenario))

        with patch.object(b, "recommend", wait_for_cancel):
            thread = Thread(target=request)
            thread.start()
            try:
                self.assertTrue(ready.wait(5))
                self.assertTrue(self.post("jobs/" + job, {})["active"])
            finally:
                resume.set()
                thread.join(5)
        self.assertEqual(results[0].status_code, 409)
        self.assertFalse(self.client.get("/api/jobs/" + job).json["active"])

    def test_pre_merge_saved_plan(self):
        sid = self.snapshot["roster"][0]["servant_id"]
        scenario = self.scenario | {"slots": [{"id": sid, "form": 0}] + [None]*5}
        payload = {"scenario": scenario, "result": self.post("calculate", scenario)}
        with b.database() as db:
            pid = db.execute(
                "INSERT INTO plans(snapshot_id, created_at, name, payload) VALUES (?,?,?,?)",
                (self.snapshot["id"], "2026-01-01", "旧版", json.dumps(payload)),
            ).lastrowid
        saved = self.client.get(f"/api/plans/{pid}").json
        self.assertEqual(saved["scenario"]["slots"], scenario["slots"])
        self.assertEqual(saved["result"], self.post("calculate", saved["scenario"]))

    def test_settings_survive_reopen_and_region_switch(self):
        sid = self.snapshot["roster"][0]["servant_id"]
        request = {"snapshot_id": self.snapshot["id"], "region": self.snapshot["region"]}
        settings = {"crowns": [sid], "presets": [{"name": "周回", "locks": [None]*6, "filters": {}, "settings": {}}]}
        for kind, value in settings.items():
            self.post("settings/" + kind, request | {"value": value})
        client = b.app.test_client()
        self.assertEqual(client.get("/api/account").json["settings"], settings)
        url = f"users/{self.user}/demo-region"
        self.assertEqual(self.post(url, {"region": "CN"})["snapshot"]["settings"], {})
        self.assertEqual(self.post(url, {"region": "JP"})["snapshot"]["settings"], settings)

    def test_legacy_filters_cannot_disable_automatic_rules(self):
        ids = [r["servant_id"] for r in self.snapshot["roster"][:5]]
        scenario = self.scenario | {"frontline": False}
        filters = dict(count=1, equip_count=0, cost=999, seconds=1, required_servants=ids,
                       required_equips=list(map(int, self.snapshot["owned_equips"]))[:5])
        req = dict(snapshot_id=scenario["snapshot_id"], scenario=scenario, filters=filters)
        best = self.post("recommendations", req)["results"][0]
        self.assertEqual(len(best["per_run"]), 5)
        self.assertEqual(sum(not e["support"] for e in best["equips"]), 5)
        scenario["slots"] = best["slots"]
        preview = self.post("preview", scenario)
        self.assertTrue(any(g["position_rate"] >= 200 for g in preview["per_run"]))
        self.assertEqual(preview["per_run"], self.post("calculate", scenario)["per_run"])
        self.assertEqual(best["score"], sum(g["theoretical"] for g in preview["per_run"]))

    def test_modes_conflict(self):
        scenario = self.scenario | dict(multi_grand=True, grand_battle=True)
        req = dict(snapshot_id=scenario["snapshot_id"], scenario=scenario, filters={})
        for url, data in (("preview", scenario), ("calculate", scenario), ("recommendations", req),
                          ("long-plan", req | {"plan": dict(runs=10, mode="auto")})):
            self.assertEqual(self.client.post("/api/"+url, json=data).status_code, 400)
        scenario["grand_battle"] = False
        req["filters"]["grand_battle"] = True
        self.assertEqual(self.client.post("/api/recommendations", json=req).status_code, 400)
