"""Planner classifications and presentation metadata from the active exporter dictionary."""

from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

from bond_calculator import form_traits, read_json


RESOURCES = Path(__file__).resolve().parents[1] / "data" / "resources"
BEAST_CLASSES = frozenset({33, 38, 40, 43})
HEROIC_PINNACLE_MASH = 9311450
CE_FAMILIES = {
    **dict.fromkeys(range(9400970, 9401070, 10), 9400970),
    **dict.fromkeys(range(9308100, 9308170, 10), 9308100),
    **dict.fromkeys(range(9311310, 9311520, 10), HEROIC_PINNACLE_MASH),
}
CE_FAMILY_NAMES = {9400970: "英灵肖像", 9308100: "英灵逢魔", HEROIC_PINNACLE_MASH: "英灵极点"}


MASH = 800100
MASH_FIVE = (800190, 800200, 800210)
MASH_PASSIVE = 200  # per mille


def finale_form(form):
    return form if form in MASH_FIVE else MASH_FIVE[0]


GRAND_CLASSES = {**{i: (i,) for i in range(1, 8)},
                 9: (9, 11, 23, 8), 10: (10, 25, 28, 33)}


def grand_classes(scenario, error):
    if not scenario.get("grand_battle"):
        return ()
    group = scenario.get("grand_class", 1)
    if type(group) is not int or group not in GRAND_CLASSES:
        raise error("请选择冠位战职阶。")
    return GRAND_CLASSES[group]


def class_group(class_id):
    return 33 if class_id in BEAST_CLASSES else class_id


@lru_cache(maxsize=2)
def _servant_rows(directory):
    return {
        row["id"]: row
        for part in sorted(directory.glob("servants.*.json"))
        for row in read_json(part)
    }


def active_directory():
    marker = RESOURCES / "active.json"
    if not marker.is_file():
        return None
    return RESOURCES / Path(read_json(marker)["directory"]).name / "data"


def active_servants():
    directory = active_directory()
    return _servant_rows(directory) if directory else {}


@lru_cache(maxsize=2)
def _equip_faces(directory):
    result = {}
    for part in sorted(directory.glob("craftEssences.*.json")):
        for row in read_json(part):
            sid = row["id"]
            image = row.get("extraAssets", {}).get("equipFace", {}).get("equip", {}).get(str(sid))
            if image and image.startswith("https://static.atlasacademy.io/"):
                result.setdefault(canonical_ce(sid), image)
    return result


def equip_faces():
    directory = active_directory()
    faces = _equip_faces(directory) if directory else {}
    return faces | {HEROIC_PINNACLE_MASH: "https://static.atlasacademy.io/JP/EquipFaces/f_93114500.png"}


@lru_cache(maxsize=2)
def _trait_labels(directory):
    path = directory / "mappingData.3.json"
    if not path.is_file():
        return {}
    return {int(key): row.get("CN") or row.get("JP") for key, row in read_json(path).get("trait", {}).items()
            if key.isdecimal() and (row.get("CN") or row.get("JP"))}


def trait_labels():
    directory = active_directory()
    return _trait_labels(directory) if directory else {}


def presentation(sid, fallback, rows):
    row = rows.get(sid, {})
    face = row.get("extraAssets", {}).get("faces", {}).get("ascension", {}).get("1")
    if face:
        url = urlsplit(face)
        if url.scheme != "https" or url.netloc != "static.atlasacademy.io":
            face = None
    return {
        "face": face,
        "rarity": row.get("rarity"),
        "class_id": class_group(row.get("classId", fallback)),
        "collection_no": row.get("collectionNo"),
    }


def has_distinct_forms(sid, servant, forms, cleared, metadata):
    if len(forms) < 2:
        return False
    if sid == 4000100:  # U-Olga Marie changes her battle kit with ascension.
        return True
    costs = metadata.get("forms", {})
    profiles = set()
    for key in forms:
        costume = servant.get("costumes", {}).get(key)
        cost = costs.get(str(costume["id"]), costs.get(key, metadata.get("cost"))) if costume else costs.get(
            key, metadata.get("cost")
        )
        profiles.add((frozenset(form_traits(servant, int(key), cleared)), cost))
    return len(profiles) > 1


def required_weight(value, error):
    if type(value) not in (float, int) or value not in (-0.5, 0, 0.5, 1, 2, 3, 5):
        raise error("必选从者权重无效。")
    return value


def planning_effects(effects):
    """Hide pure 2.5% cards from new plans without invalidating saved calculations."""
    grouped = {}
    for (ce, mlb, _), entries in effects.items():
        if mlb:
            grouped.setdefault(ce, []).extend(effect for effect, _, _ in entries)
    omitted = {ce for ce, rows in grouped.items() if rows and all(
        e["percent"] == 2.5 and not e["flat_points"] for e in rows)}
    return {key: entries for key, entries in effects.items() if key[0] not in omitted}


def support_ce_allowed(ce, effects):
    if canonical_ce(ce) == 9308100:
        return False
    entries = effects.get((ce, True, True), ())
    return bool(entries) and not (
        len(entries) == 1 and round(entries[0][0]["percent"] * 10) == 50 and not entries[0][0]["flat_points"]
    )


def unconditional_five_percent(ce, effects):
    entries = effects.get((ce, True, False), ())
    return bool(entries) and all(
        effect["scope"] == "party" and not groups and not partial and not effect["flat_points"]
        and not effect["wearer_traits"] and not effect["wearer_trait"]
        for effect, groups, partial in entries
    ) and sum(round(effect["percent"] * 10) for effect, _, _ in entries) == 50


def playable(sid, servants, rows):
    if sid not in servants or not servants[sid].get("bondGrowth"):
        return False
    row = rows.get(sid)
    return row is None or (
        row.get("collectionNo", 0) > 0
        and (row.get("type", "normal") in {"normal", "heroine"} or sid in {600710, 2501500, 1002100, 505700})
    )


def canonical_ce(ce_id):
    return CE_FAMILIES.get(ce_id, ce_id)


def family_inventory(counts):
    combined = {}
    for sid, count in counts.items():
        canonical = canonical_ce(int(sid))
        combined[canonical] = 1 if canonical in CE_FAMILY_NAMES else count
    return combined
