"""Offline update fixtures. No writes to the game catalog or user database."""
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import bond_planner as b
import game_data_update as u
from bench_bond import run

WHITE = 99009123
NEW = 99009001
OLD = 100100
FIRST = 99009200
RULES = [
    ("中庸且男性", [[305, 1]], [], lambda t: 305 in t and 1 in t),
    ("中庸或中立", [], [305, 302], lambda t: 305 in t or 302 in t),
    ("中庸且非天", [[305, -200]], [], lambda t: 305 in t and 200 not in t),
    ("白发", [], [WHITE], lambda t: WHITE in t),
]


def fixture(region):
    base = u.catalog().get("regions", {}).get(region, {}).get("master") or u.read_json(u.DATA / (region+".json"))
    dictionary = b.servant_dictionary(region)
    meta = b.formation_metadata(region)
    units = []
    for row in base["servants"]:
        key = str(row["id"])
        unit = dict(type="normal", rarity=4, collectionNo=1, extraAssets={},
                    classId=meta["servant"][key]["class"])
        unit.update(dictionary.get(row["id"], {}))
        unit.update(row, cost=meta["servant"][key]["cost"], profile={"costume":row["costumes"]})
        units.append(unit)
    old = next(row for row in units if row["id"] == OLD)
    old["traits"] = [*old["traits"], WHITE]
    units.append(dict(old, id=NEW, name="模拟新从者", collectionNo=99991, traits=[WHITE,305,302,200,1],
                      ascensionAdd={}, traitAdd=[], profile={}, extraAssets={}))
    cards = [dict(c, cost=meta["equip"].get(str(c["id"]),{}).get("cost",12),extraAssets={})
             for c in base["equips"]]
    for i,(name,groups,partial,_) in enumerate(RULES):
        tags = lambda group: [{"id":v} for v in group]
        func = dict(funcType="servantFriendshipUp",funcTargetType="ptFull",svals=[{"RateCount":200}],
                    functvals=tags(partial),overWriteTvalsList=[tags(g) for g in groups])
        cards.append(dict(id=FIRST+i,name=name,cost=12,extraAssets={},
                          skills=[dict(num=1,condLimitCount=4,functions=[func])]))
    with patch.object(u,"_download",side_effect=[json.dumps(units), json.dumps(cards)]):
        data = u._region_data(region)
    changes = u._changes(base,data["master"])
    return data,changes


class TraitUpdateTests(unittest.TestCase):
    def test_new_effects(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        cache = patch.object(b.bond_precompute, "PATH", Path(temp.name) / "fixture.sqlite3")
        cache.start()
        self.addCleanup(cache.stop)
        self.addCleanup(b.bond_precompute._memory.clear)
        for region in u.REGIONS:
            data,changes = fixture(region)
            print(region,changes)
            self.assertEqual((changes["servants"],changes["equips"],changes["traits"]),(1,4,1))
            catalog = dict(updated_at="fixture-"+region,regions={region:data},translations={"trait":{str(WHITE):"白发"}})
            with patch.object(u,"_catalog",catalog):
                self.check_region(region)

    def check_region(self,region):
        snap = b.demo_snapshot(region)
        snap["owned_equips"] = {str(k):1 for k in snap["owned_equips"]}
        units,effects,_ = b.master_data(region)
        conditions = b.bond_target_conditions(effects)
        index = b.static_index(region)
        forms = [(r["servant_id"],int(f)) for r in snap["roster"] for f in r["forms"]]
        print("roster",len(snap["roster"]),"forms",len(forms))
        for i,(name,_,_,expected) in enumerate(RULES):
            ce = FIRST+i
            hits,base_hits = [],[]
            for sid,form in forms:
                traits = b.form_traits(units[sid],form,set())
                want = expected(traits)
                vector = index.vectors[index.forms[sid, form]]
                for aid in (False, True):
                    self.assertEqual(vector.get((ce, aid), (0, 0)), (200 if want else 0, 0))
                self.assertEqual(ce in b.matching_bond_equips(traits,conditions),want,(region,name,sid,form))
                if want:
                    hits.append((sid,form))
                    if not form:
                        base_hits.append(sid)
                for aid in (False,True):
                    slots = [None]*6
                    slots[3] = dict(id=sid,form=form,ce_id=0 if aid else ce)
                    slots[5] = dict(id=0,support_type="friend",ce_id=ce if aid else 0)
                    party = b.parse_scenario(dict(slots=slots,quest=dict(base=1000)),snap)[0]
                    result = b.theoretical_band(party,{sid:{"level":0}},1000,False,False)[0]
                    self.assertEqual(result["theoretical"],1200 if want else 1000,(region,name,sid,form,aid))
            if i==3:
                self.assertEqual(set(base_hits),{OLD,NEW})
            slots = [None]*5+[dict(id=0,support_type="friend")]
            filters = dict(required_equips=[ce],fixed_costs={"6":0},seconds=1,cost=114)
            team = run(dict(snap,owned_equips={str(ce):1}),filters,slots=slots)["results"][0]
            # Three front and two back members. Only the two white-haired units
            # can receive the fourth bonus, so both should be in front.
            self.assertEqual(team["score"],3*1440 + 2*1200 if i<3 else 2*1440 + 1200 + 2*1000)
            if i==3:
                self.assertEqual(b.equip_bond_summary(ce,effects,b.trait_labels()),"白发+20%")
                with patch.dict(u._catalog,translations={}):
                    self.assertEqual(b.equip_bond_summary(ce,effects,b.trait_labels()),f"特性 {WHITE}+20%")
                    again = run(dict(snap,owned_equips={str(ce):1}),filters,slots=slots)["results"][0]
                    self.assertEqual(again["score"],team["score"])
                    self.assertTrue({OLD,NEW} <= {r["id"] for r in again["slots"][:3]})
            actual = b.simulate(dict(slots=team["slots"],quest=dict(base=1000),fixed_costs={"6":0}),snap)
            self.assertEqual(sum(g["theoretical"] for g in actual["per_run"]),team["score"])
            print(name,len(base_hits),len(hits),team["score"],b.equip_bond_summary(ce,effects,b.trait_labels()),
                  [units[s]["name"] for s in base_hits[:3]])
