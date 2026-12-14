"""Refresh public game dictionaries without changing local account data."""

import hashlib
import json
import os
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import Request, urlopen

from flask import g, has_request_context

from bond_calculator import DATA, bonus_effects, form_traits, read_json, trait_ids
from planner_catalog import HEROIC_PINNACLE_MASH, active_servants, canonical_ce, equip_faces, playable
from planner_images import cache_thumbnail, thumbnail_path


ATLAS = "https://api.atlasacademy.io/export"
MAPPING = "https://raw.githubusercontent.com/chaldea-center/chaldea-data/main/dist/mappingData.3.json"
REGIONS = ("CN", "JP")
UPDATE_FILE = DATA / "updated-catalog.json"
MAX_EXPORT = 96 * 1024 * 1024


def _validate(saved):
    if saved["schema"] != 1 or set(saved["regions"]) != set(REGIONS) or not saved["updated_at"]:
        raise ValueError("资料版本或区服不完整")
    for region in REGIONS:
        data = saved["regions"][region]
        master = data["master"]
        if not master["servants"] or not master["equips"]:
            raise ValueError("从者或礼装资料为空")
        for row in master["servants"]:
            key = str(row["id"])
            if key not in data["servant_rows"] or key not in data["metadata"]["servant"]:
                raise ValueError("从者资料缺失")
            for form in [0, *row["costumes"]]:
                form_traits(row, int(form), set())
        for card in master["equips"]:
            if str(card["id"]) not in data["metadata"]["equip"] or not list(bonus_effects([card])):
                raise ValueError("礼装资料缺失")


def _load():
    for path in (UPDATE_FILE, UPDATE_FILE.with_suffix(".previous.json")):
        try:
            saved = read_json(path)
            _validate(saved)
            return saved
        except (OSError, KeyError, TypeError, ValueError, AttributeError, IndexError):
            continue
    return {}


_catalog = _load()
_lock = threading.Lock()
_status = {"running": False, "checked_at": None, "error": None, "stage": "idle", "detail": "",
           "images": None, "images_running": False, "images_error": None}


def _set_stage(stage, detail):
    with _lock:
        _status["stage"] = stage
        _status["detail"] = detail


def catalog():
    if not has_request_context():
        return _catalog
    if "game_catalog" not in g:
        g.game_catalog = _catalog
    return g.game_catalog


def _download(url, limit=MAX_EXPORT):
    with urlopen(Request(url, headers={"User-Agent": "FGO Bond Planner"}), timeout=40) as reply:
        raw = reply.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("上游数据文件超过大小限制")
    return raw


def _region_data(region):
    servants_raw = json.loads(_download(f"{ATLAS}/{region}/nice_servant_lore.json"))
    equips_raw = json.loads(_download(f"{ATLAS}/{region}/nice_equip.json"))
    old_metadata = read_json(DATA / f"{region}-formation.json")
    servants, equips, faces, dictionary = [], [], {}, {}
    metadata = {"servant": {}, "equip": {}}
    for row in servants_raw:
        sid = str(row["id"])
        costume_rows = (row.get("profile") or {}).get("costume") or {}
        individuality = (row.get("ascensionAdd") or {}).get("individuality") or {}
        servants.append({
            "id": row["id"], "name": row["name"], "bondGrowth": row["bondGrowth"],
            "traits": sorted(trait_ids(row.get("traits", []))),
            "traitAdd": row.get("traitAdd") or [],
            "ascensionAdd": {"individuality": individuality},
            "costumes": {key: {"id": value["id"], "name": value["name"]}
                         for key, value in costume_rows.items()},
        })
        dictionary[sid] = {
            "type": row["type"], "rarity": row["rarity"], "classId": row["classId"],
            "collectionNo": row["collectionNo"], "extraAssets": {"faces": row["extraAssets"].get("faces", {})},
        }
        metadata["servant"][sid] = {
            "cost": row["cost"], "class": row["classId"],
            "forms": old_metadata["servant"].get(sid, {}).get("forms", {}),
        }
    for row in equips_raw:
        sid = str(row["id"])
        metadata["equip"][sid] = {"cost": row["cost"]}
        card = {"id": row["id"], "name": row["name"], "skills": row.get("skills") or []}
        if next(bonus_effects([card]), None) is None:
            continue
        equips.append(card)
        face = row["extraAssets"].get("equipFace", {}).get("equip", {}).get(sid)
        if face and face.startswith("https://static.atlasacademy.io/"):
            faces.setdefault(str(canonical_ce(row["id"])), face)
    previous = _catalog.get("regions", {}).get(region, {}).get("master") or read_json(DATA / f"{region}.json")
    previous_cards = [card for card in previous["equips"] if next(bonus_effects([card]), None) is not None]
    for key, rows, baseline in (("servants", servants, previous["servants"]), ("equips", equips, previous_cards)):
        ids = [row["id"] for row in rows]
        if len(ids) != len(set(ids)) or not {row["id"] for row in baseline} <= set(ids):
            raise ValueError(f"{region} 的{key}数据不完整，已保留上一版")
    return {"master": {"servants": servants, "equips": equips}, "metadata": metadata,
            "servant_rows": dictionary, "equip_faces": faces}


def _translations(raw):
    mapping = json.loads(raw)
    result = {}
    for key in ("svt_names", "ce_names", "costume_names", "trait"):
        values = mapping[key]
        if not isinstance(values, dict) or not values:
            raise ValueError(f"Chaldea 的 {key} 映射不完整")
        result[key] = {name: row.get("CN") or (row.get("JP") if key == "trait" else None)
                       for name, row in values.items() if isinstance(row, dict)}
    return result


def _changes(previous, current):
    def index(master):
        units = {row["id"]: row for row in master["servants"]}
        cards = {}
        for effect, groups, partial in bonus_effects(master["equips"]):
            key = canonical_ce(effect["ce_id"])
            rule = {k:v for k,v in effect.items() if k not in ("ce_id", "name")}
            cards.setdefault(key, set()).add((json.dumps(rule,sort_keys=True),
                                               tuple(sorted(tuple(sorted(g)) for g in groups)),tuple(sorted(partial))))
        return units, cards
    old, before = index(previous)
    new, after = index(current)
    common = old.keys() & new.keys()
    def changed_traits(a, b):
        forms = set(range(5)) | {int(k) for k in a["costumes"].keys() & b["costumes"].keys()}
        quests = {t["condId"] for row in (a, b) for t in row.get("traitAdd", [])
                  if not t["eventId"] and t["condType"] == "questClear"}
        return any(form_traits(a, form, cleared) != form_traits(b, form, cleared)
                   for form in forms for cleared in [set(), *({q} for q in quests)])
    return dict(servants=len(new.keys()-old.keys()), equips=len(after.keys()-before.keys()),
                effects=sum(before[k]!=after[k] for k in before.keys() & after.keys()),
                forms=sum(len(new[k]["costumes"].keys()-old[k]["costumes"].keys()) for k in common),
                traits=sum(changed_traits(old[k],new[k]) for k in common))


def _write(path, data):
    with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temporary_path = Path(temp.name)
    try:
        temporary_path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        os.replace(temporary_path, path)
    finally:
        temporary_path.unlink(missing_ok=True)


def _update_catalog(now):
    global _catalog
    _set_stage("checking", "正在检查国服、日服版本与翻译映射…")
    with ThreadPoolExecutor(max_workers=3) as pool:
        jobs = {region: pool.submit(_download, f"{ATLAS}/{region}/info.json", 65536) for region in REGIONS}
        mapping_job = pool.submit(_download, MAPPING, 16 * 1024 * 1024)
        versions = {region: json.loads(job.result())["hash"] for region, job in jobs.items()}
        if not all(isinstance(value, str) and value for value in versions.values()):
            raise ValueError("Atlas Academy 版本号无效")
        mapping = mapping_job.result()
        versions["translation"] = hashlib.sha256(mapping).hexdigest()
        if versions == _catalog.get("versions"):
            return False
        old_versions = _catalog.get("versions", {})
        pending = [region for region in REGIONS if versions[region] != old_versions.get(region)]
        if pending:
            labels = "、".join("国服" if region == "CN" else "日服" for region in pending)
            _set_stage("downloading", f"正在下载{labels}从者与礼装资料…")
        jobs = {region: pool.submit(_region_data, region) for region in pending}
        regions = dict(_catalog.get("regions", {}))
        regions.update({region: job.result() for region, job in jobs.items()})
    _set_stage("saving", "正在校验并写入本地资料库…")
    updated = {"schema": 1, "updated_at": now, "versions": versions,
               "regions": regions, "translations": _translations(mapping)}
    _validate(updated)
    updated["report"] = {
        region: _changes(_catalog.get("regions", {}).get(region, {}).get("master")
                         or read_json(DATA / f"{region}.json"), regions[region]["master"])
        for region in pending
    }
    if _catalog:
        _write(UPDATE_FILE.with_suffix(".previous.json"), _catalog)
    _write(UPDATE_FILE, updated)
    _catalog = updated
    return True


def _thumbnail_paths(regions):
    bundled = equip_faces()
    paths = set()
    if not regions:
        rows = {str(key): row for key, row in active_servants().items()}
        regions = {
            region: {"master": read_json(DATA / f"{region}.json"), "servant_rows": rows, "equip_faces": {}}
            for region in REGIONS
        }
    for data in regions.values():
        servants = {row["id"]: row for row in data["master"]["servants"]}
        rows = {int(sid): row for sid, row in data["servant_rows"].items()}
        for sid, row in rows.items():
            if playable(sid, servants, rows):
                face = row["extraAssets"].get("faces", {}).get("ascension", {}).get("1")
                paths.add(thumbnail_path(face))
        for ce in {canonical_ce(row["id"]) for row in data["master"]["equips"]}:
            face = data["equip_faces"].get(str(ce)) if ce != HEROIC_PINNACLE_MASH else None
            paths.add(thumbnail_path(face or bundled.get(ce)))
    paths.discard(None)
    return paths


def _prefetch_images(cache, regions):
    paths = _thumbnail_paths(regions)
    missing = sorted(path for path in paths if not (cache / path).is_file())
    done, failed = len(paths) - len(missing), 0

    def publish():
        with _lock:
            _status["images"] = {"done": done, "total": len(paths), "failed": failed}

    publish()
    with ThreadPoolExecutor(max_workers=6) as pool:
        jobs = [pool.submit(cache_thumbnail, cache, path) for path in missing]
        for job in as_completed(jobs):
            try:
                job.result()
            except (OSError, ValueError):
                failed += 1
            done += 1
            publish()


def _refresh(after_update=None):
    now = datetime.now(timezone.utc).isoformat()
    try:
        changed = _update_catalog(now)
        if changed and after_update:
            after_update()
        _set_stage("done", "资料已更新" if changed else "当前已是最新资料")
    except Exception as error:
        with _lock:
            _status["error"] = str(error)
            _status["stage"] = "error"
            _status["detail"] = str(error)
    finally:
        with _lock:
            _status.update(running=False, checked_at=now)


def status():
    with _lock:
        return {**_status, "updated_at": _catalog.get("updated_at"), "report": _catalog.get("report")}


def start(after_update=None):
    with _lock:
        if not _status["running"]:
            _status.update(running=True, error=None, stage="checking", detail="正在准备检查更新…")
            threading.Thread(target=_refresh, args=(after_update,), daemon=True).start()
    return status()


def _cache_images(cache, regions):
    try:
        _prefetch_images(cache, regions)
    except (OSError, ValueError, KeyError, TypeError) as error:
        with _lock:
            _status["images_error"] = str(error)
    finally:
        with _lock:
            _status["images_running"] = False


def start_images(cache):
    with _lock:
        if not _status["images_running"]:
            _status.update(images_running=True, images_error=None, images=None)
            threading.Thread(target=_cache_images, args=(cache, _catalog.get("regions")),
                             daemon=True).start()
    return status()
