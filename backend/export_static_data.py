"""Export compact pre-merged CN/JP game data bundles for standalone Web/PWA/Android builds."""

import json
from pathlib import Path

from bond_calculator import bonus_effects
from bond_planner import _bundled_metadata, master_data, servant_dictionary, trait_labels
from planner_catalog import canonical_ce, equip_faces, playable, presentation

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "planner-ui" / "public-standalone" / "data"


def export_region(region: str) -> dict:
    servants_map, effects_map, equips_list = master_data(region)
    meta = _bundled_metadata(region)
    dictionary = servant_dictionary(region)
    bundled_faces = equip_faces()
    labels = trait_labels()

    servants_out = []
    for sid, svt in sorted(servants_map.items()):
        if not playable(sid, servants_map, dictionary):
            continue
        details = meta["servant"].get(str(sid), {})
        pres = presentation(sid, details.get("class"), dictionary)
        servants_out.append({
            "id": sid,
            "name": svt["name"],
            "bondGrowth": svt["bondGrowth"],
            "traits": svt.get("traits", []),
            "traitAdd": svt.get("traitAdd", []),
            "ascensionAdd": svt.get("ascensionAdd", {}),
            "costumes": svt.get("costumes", {}),
            "cost": details.get("cost", 0),
            "formCosts": details.get("forms", {}),
            "classId": pres["class_id"],
            "rarity": pres["rarity"],
            "collectionNo": pres["collection_no"],
            "face": pres["face"],
        })

    # Pre-extract only canonical bond-bonus CEs with parsed effects and cost
    ce_by_canonical = {}
    for cid, ce_name in sorted(equips_list.items()):
        entries = []
        for mlb in (False, True):
            for support in (False, True):
                for eff, groups, partial in effects_map.get((cid, mlb, support), ()):
                    entries.append({
                        "limit_broken": eff["limit_broken"],
                        "support": eff["support"],
                        "scope": eff["scope"],
                        "percent": eff["percent"],
                        "flat_points": eff["flat_points"],
                        "wearer_traits": eff["wearer_traits"],
                        "wearer_trait": eff["wearer_trait"],
                        "groups": [sorted(g) for g in groups],
                        "partial": sorted(partial),
                    })
        if not entries:
            continue
        cost = meta["equip"].get(str(cid), {}).get("cost", 0)
        ce_by_canonical[cid] = {
            "id": cid,
            "name": ce_name,
            "cost": cost,
            "face": bundled_faces.get(cid),
            "effects": entries,
        }

    # Include only trait labels actually referenced by servants or CEs to keep bundle small
    used_traits = set()
    for ce in ce_by_canonical.values():
        for eff in ce["effects"]:
            for g in eff["groups"]:
                used_traits.update(abs(t) for t in g)
            used_traits.update(abs(t) for t in eff["partial"])
            used_traits.update(abs(t) for t in eff["wearer_traits"])
            if eff["wearer_trait"]:
                used_traits.add(abs(eff["wearer_trait"]))
    slim_labels = {str(tid): labels[tid] for tid in sorted(used_traits) if tid in labels}

    return {
        "region": region,
        "servants": servants_out,
        "equips": sorted(ce_by_canonical.values(), key=lambda x: x["id"]),
        "traitLabels": slim_labels,
    }


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for region in ("CN", "JP"):
        data = export_region(region)
        target = OUT / f"{region}.json"
        raw = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        target.write_text(raw, encoding="utf-8")
        print(f"Exported {target.relative_to(ROOT)}: {len(data['servants'])} servants, "
              f"{len(data['equips'])} CEs, {len(raw) / 1024:.1f} KB")


if __name__ == "__main__":
    main()
