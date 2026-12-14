"""Read an FGO Stat Exporter JSON and produce a local bond report."""

import argparse
import json
from collections import defaultdict
from pathlib import Path


DATA = Path(__file__).resolve().parents[1] / "data" / "bond-data"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def number(row, key):
    value = row.get(key)
    if type(value) is int and value >= 0:
        return value
    if isinstance(value, str) and value.isascii() and value.isdecimal():
        return int(value)
    return None


def bond_progress(row, growth):
    rank = number(row, "friendshipRank")
    points = number(row, "friendship")
    unlocks = number(row, "friendshipExceedCount")
    base_cap = 5 if number(row, "svtId") == 800100 else 10
    cap = min(16, base_cap + unlocks) if unlocks is not None else None
    # Some special variants have a shorter published growth table.
    if cap is not None and 0 < len(growth) < 10:
        cap = min(cap, len(growth))
    capped = rank >= cap if rank is not None and cap is not None else None
    if rank is None or rank > 16:
        case = None
    elif rank < 10:
        case = 1
    elif rank == 16:
        case = 6
    elif capped is None:
        case = None
    elif rank == 15:
        case = 4 if capped else 5
    else:
        case = 2 if capped else 3
    next_rank = rank + 1 if rank is not None and rank < 16 else None
    current_threshold = 0 if rank == 0 else (growth[rank - 1] if rank is not None and 0 < rank <= len(growth) else None)
    target = growth[rank] if next_rank is not None and rank < len(growth) else None
    return {
        "case": case,
        "level": rank,
        "points": points,
        "unlocked_cap": cap,
        "at_cap": True if rank == 16 else capped,
        "next_level": next_rank if target is not None or capped is False else None,
        "current_threshold": current_threshold,
        "next_threshold": target,
        "remaining": max(0, target - points) if target is not None and points is not None else None,
        "requires_cap_unlock": capped if target is not None else None,
    }


def trait_ids(values):
    return {value["id"] if isinstance(value, dict) else value for value in values}


def matches(traits, signed, *, require_all):
    if not signed:
        return True
    positive = {value for value in signed if value > 0}
    negative = {-value for value in signed if value <= 0}
    if require_all:
        return positive <= traits and (not negative or not negative <= traits)
    return (not positive or bool(positive & traits)) and not (negative & traits)


def form_traits(servant, form, cleared_quests):
    overrides = servant.get("ascensionAdd", {}).get("individuality", {})
    costume = servant.get("costumes", {}).get(str(form), {})
    costume_overrides = overrides.get("costume", {})
    values = (overrides.get("ascension", {}).get(str(form))
              or costume_overrides.get(str(form))
              or costume_overrides.get(str(costume.get("id"))))
    traits = trait_ids(values or servant.get("traits", []))
    for addition in servant.get("traitAdd", []):
        if addition["eventId"] or addition["limitCount"] not in (-1, costume.get("id", form)):
            continue
        if addition["condType"] == "none" or (
            addition["condType"] == "questClear" and addition["condId"] in cleared_quests
        ):
            traits.update(trait_ids(addition["trait"]))
    return traits


def bonus_effects(equips):
    for ce in equips:
        for group in (False, True):
            by_slot = defaultdict(list)
            for skill in ce.get("skills", []):
                by_slot[skill["num"]].append(skill)
            for skills in by_slot.values():
                preferred = [skill for skill in skills if skill["condLimitCount"] == (4 if group else 0)]
                for skill in preferred or skills:
                    if skill["condLimitCount"] > (4 if group else 0):
                        continue
                    for func in skill["functions"]:
                        if func["funcType"] != "servantFriendshipUp" or func.get("funcquestTvals"):
                            continue
                        base = next(iter(func["svals"]), {})
                        if base.get("EventId"):
                            continue
                        scope = func["funcTargetType"]
                        if scope == "self" and ce["id"] == 9401060:
                            scope = "ptFull"
                        if scope not in ("self", "ptFull"):
                            continue
                        groups = func.get("overWriteTvalsList") or (func.get("script") or {}).get("overwriteTvals") or []
                        for support in (False, True):
                            vals = (func.get("followerVals") or [base])[0] if support else base
                            if (support and vals.get("ApplySupportSvt") == 0) or vals.get("EventId"):
                                continue
                            rate, flat = vals.get("RateCount", 0), vals.get("AddCount", 0)
                            if rate <= 0 and flat <= 0:
                                continue
                            yield {
                                "ce_id": ce["id"], "name": ce["name"],
                                "limit_broken": group, "support": support,
                                "scope": "wearer" if scope == "self" else "party",
                                "percent": rate / 10, "flat_points": flat,
                                "wearer_traits": sorted(trait_ids(skill.get("actIndividuality") or [])),
                                "wearer_trait": vals.get("Individuality") or None,
                            }, [trait_ids(g) for g in groups if g], trait_ids(func.get("functvals") or [])


def build_report(payload, region, servants, equips):
    tables = payload["cache"]["replaced"]
    collections = {number(row, "svtId"): row for row in tables["userSvtCollection"]}
    copies = defaultdict(set)
    for table in ("userSvt", "userSvtStorage"):
        for row in tables.get(table, []):
            sid = number(row, "svtId")
            if sid is not None:
                copies[sid].add(number(row, "limitCount"))
    owned_ce_ids = {number(row, "equipId") for row in tables.get("userEquip", [])}
    cleared = {number(row, "questId") for row in tables.get("userQuest", []) if number(row, "clearNum")}
    effects = list(bonus_effects(equips))
    output = []
    for sid, forms in sorted(copies.items()):
        servant = servants.get(sid)
        collection = collections.get(sid, {})
        bonuses = None
        if servant is not None:
            forms = {form for form in forms if form is not None}
            # Copies can select earlier ascensions. The export does not identify
            # the appearance that will be selected in a future party.
            candidates = set(range(min(max(forms), 4) + 1)) if forms else {0}
            costumes = servant.get("costumes", {})
            unlocked_costumes = {str(value) for value in collection.get("costumeIds") or []}
            candidates.update(
                int(form) for form, costume in costumes.items()
                if str(costume["id"]) in unlocked_costumes or form in unlocked_costumes
                or costume["id"] in forms or int(form) in forms
            )
            traits_by_form = {form: form_traits(servant, form, cleared) for form in sorted(candidates)}
            bonuses = []
            for effect, groups, partial in effects:
                matching_forms = [
                    form for form, traits in traits_by_form.items()
                    if (any(matches(traits, g, require_all=True) for g in groups)
                        if groups else matches(traits, partial, require_all=False))
                    and (effect["scope"] != "wearer" or (
                        matches(traits, effect["wearer_traits"], require_all=False)
                        and matches(traits, [effect["wearer_trait"]] if effect["wearer_trait"] else [], require_all=False)
                    ))
                ]
                if matching_forms:
                    owned = effect["ce_id"] in owned_ce_ids if "userEquip" in tables else None
                    bonuses.append(effect | {"forms": matching_forms, "owned": owned})
        progress = bond_progress(collection | {"svtId": sid}, servant["bondGrowth"] if servant else [])
        output.append({"servant_id": sid, "name": servant["name"] if servant else None,
                       **progress, "bond_bonus_ces": bonuses,
                       "costume_names": {form: costume["name"] for form, costume in costumes.items()
                                         if int(form) in candidates} if servant else None})
    return {"region": region, "servants": output}


def main():
    parser = argparse.ArgumentParser(description="计算 FGO 统计 JSON 中每位持有从者的羁绊进度和礼装加成")
    parser.add_argument("export", type=Path, help="fgo-stat-exporter 导出的 JSON")
    parser.add_argument("-o", "--output", type=Path, help="保存计算结果的 JSON 路径")
    parser.add_argument("--region", choices=("CN", "JP"), help="覆盖根据好友码识别的区服")
    args = parser.parse_args()
    try:
        payload = read_json(args.export)
        tables = payload["cache"]["replaced"]
        region = args.region
        if not region:
            code = str(tables["userGame"][0]["friendCode"])
            region = "JP" if len(code) == 9 else "CN"
        master = read_json(DATA / f"{region}.json")
        servants = {row["id"]: row for row in master["servants"]}
        equips = master["equips"]
        result = build_report(payload, region, servants, equips)
        rendered = json.dumps(result, ensure_ascii=False, indent=2)
        if args.output:
            if args.output.resolve() == args.export.resolve():
                parser.error("输出路径不能与原始导出文件相同")
            with args.output.open("x", encoding="utf-8") as report:
                report.write(rendered + "\n")
        else:
            print(rendered)
    except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError) as error:
        parser.error(f"无法生成羁绊报告（{type(error).__name__}）")


if __name__ == "__main__":
    main()
