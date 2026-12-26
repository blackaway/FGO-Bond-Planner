"""Local FGO bond planner and JSON API."""

import argparse
from hashlib import sha256
from threading import Lock
from collections import OrderedDict
import json
import sqlite3
from bisect import bisect_right
from collections import Counter, defaultdict
from contextlib import contextmanager
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_from_directory

from bond_calculator import DATA, bond_progress, bonus_effects, build_report, form_traits, matches, number, read_json
from bond_recommend import recommend as _recommend, describe_equips
from planner_catalog import required_weight
import bond_precompute
from bond_jobs import control, tracked
import game_data_update as updates
from planner_images import serve_thumbnail
from planner_catalog import grand_classes, MASH, MASH_FIVE, MASH_PASSIVE, finale_form
from planner_catalog import (
    HEROIC_PINNACLE_MASH, CE_FAMILY_NAMES, active_servants as bundled_servants, class_group, canonical_ce, equip_faces as bundled_faces,
    family_inventory, planning_effects, has_distinct_forms, playable, presentation, support_ce_allowed, trait_labels as bundled_traits,
)


ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "planner-ui" / "dist"
app = Flask(__name__, static_folder=None)
app.add_url_rule("/api/jobs/<ident>", view_func=control, methods=["GET","POST"])
app.config["MAX_CONTENT_LENGTH"] = 32 * 1024 * 1024
app.config["DATABASE"] = ROOT / "bond-planner.sqlite3"
app.config["THUMBNAIL_CACHE"] = ROOT / "image-cache"
app.config["TRUSTED_HOSTS"] = ["127.0.0.1", "localhost"]


class InputError(ValueError):
    pass


@app.errorhandler(InputError)
def bad_input(error):
    return jsonify(error=str(error)), 400


@app.errorhandler(413)
def too_large(_error):
    return jsonify(error="导入文件超过 32 MB。"), 413


def integer(value, label, low, high):
    if type(value) is not int or not low <= value <= high:
        raise InputError(f"{label}须为 {low} 至 {high} 的整数。")
    return value


def master_data(region):
    return _master_data(region, updates.catalog().get("updated_at"))


@lru_cache(maxsize=6)
def _master_data(region, revision):
    data = updates.catalog()
    master = data.get("regions", {}).get(region, {}).get("master") or read_json(DATA / f"{region}.json")
    mapping = data.get("translations", {})
    def display_name(section, original):
        return (mapping.get(section, {}).get(original) or original) if region == "JP" else original

    servants = {row["id"]: row for row in master["servants"]}
    servants = {
        sid: row | {"name": display_name("svt_names", row["name"]),
                    "costumes": {key: value | {"name": display_name("costume_names", value["name"])}
                                 for key, value in row["costumes"].items()}}
        for sid, row in servants.items()
    }
    effects = {}
    representative = {}
    for row in master["equips"]:
        representative.setdefault(canonical_ce(row["id"]), row | {"name": display_name("ce_names", row["name"])})
    if region == "CN" and HEROIC_PINNACLE_MASH not in representative:
        # Older CN exports predate the finale. Use the bundled JP family entry.
        jp = read_json(DATA / "JP.json")
        representative[HEROIC_PINNACLE_MASH] = next(
            row for row in jp["equips"] if canonical_ce(row["id"]) == HEROIC_PINNACLE_MASH)
    for effect, groups, partial in bonus_effects(representative.values()):
        ce = canonical_ce(effect["ce_id"])
        effect = effect | {"ce_id": ce, "name": CE_FAMILY_NAMES.get(ce, effect["name"])}
        key = (ce, effect["limit_broken"], effect["support"])
        effects.setdefault(key, []).append((effect, groups, partial))
    equips = {ce: CE_FAMILY_NAMES.get(ce, row["name"]) for ce, row in representative.items()}
    return servants, effects, equips


def servant_dictionary(region):
    rows = updates.catalog().get("regions", {}).get(region, {}).get("servant_rows")
    return {int(key): row for key, row in rows.items()} if rows is not None else bundled_servants()


def static_index(region):
    units, effects, _ = master_data(region)
    return bond_precompute.get(region, units, effects, formation_metadata(region), servant_dictionary(region))


def recommend(body, snapshot, metadata, parse, settle, overrides_for, integer, error, effects, **kwargs):
    region = snapshot["region"]
    index = static_index(region) if effects is master_data(region)[1] else None
    if parse is parse_scenario:
        traits, cleared = {}, set(snapshot["cleared"])
        def cached_parse(source, account):
            return parse_scenario(source, account, trait_cache=traits, cleared=cleared)
        parse = cached_parse
    return _recommend(body, snapshot, metadata, parse, settle, overrides_for, integer, error, effects,
                      index=index, **kwargs)


def warm_projections():
    for region in updates.REGIONS:
        static_index(region)


def trait_labels():
    labels = updates.catalog().get("translations", {}).get("trait", {})
    return bundled_traits() | {int(key): name for key, name in labels.items() if key.isdecimal() and name}


@contextmanager
def database():
    conn = sqlite3.connect(app.config["DATABASE"])
    conn.row_factory = sqlite3.Row
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS snapshots (
            id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS desktop_settings (
            snapshot_id INTEGER REFERENCES snapshots(id) ON DELETE CASCADE,
            region TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,
            PRIMARY KEY (snapshot_id, region, kind)
        );
        CREATE TABLE IF NOT EXISTS plans (
            id INTEGER PRIMARY KEY, snapshot_id INTEGER NOT NULL REFERENCES snapshots(id),
            created_at TEXT NOT NULL, name TEXT NOT NULL, payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS local_users (
            id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
            snapshot_id INTEGER UNIQUE REFERENCES snapshots(id)
        );
        CREATE TABLE IF NOT EXISTS user_selection (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            user_id INTEGER REFERENCES local_users(id)
        );
        CREATE TABLE IF NOT EXISTS demo_account (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            user_id INTEGER NOT NULL REFERENCES local_users(id)
        );
        CREATE TABLE IF NOT EXISTS demo_inactive_snapshots (
            region TEXT PRIMARY KEY CHECK (region IN ('CN', 'JP')),
            snapshot_id INTEGER NOT NULL REFERENCES snapshots(id)
        );
    """)
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def snapshot_row(snapshot_id=None, *, include_display=True):
    with database() as db:
        if snapshot_id is None:
            row = db.execute("SELECT * FROM snapshots ORDER BY id DESC LIMIT 1").fetchone()
        else:
            row = db.execute("SELECT * FROM snapshots WHERE id = ?", (snapshot_id,)).fetchone()
        if row is None:
            return None
        payload = json.loads(row["payload"])
        if include_display:
            payload["settings"] = {kind: json.loads(value) for kind, value in db.execute(
                "SELECT kind, payload FROM desktop_settings WHERE snapshot_id = ? AND region = ?",
                (row["id"], payload["region"]),
            )}
    region = payload["region"]
    servants, effects, equips = master_data(region)
    dictionary = servant_dictionary(region)
    meta = formation_metadata(region)["servant"]
    inventory = {int(key): value for key, value in (payload["owned_equips"] or {}).items()}
    if not payload.get("inventory_v2"):
        for item in payload["roster"]:
            sid = item["servant_id"]
            if canonical_ce(sid) in equips:
                inventory.setdefault(sid, 1)
    payload["owned_equips"] = {str(key): value for key, value in family_inventory(inventory).items()}
    roster = []
    cleared = set(payload.get("cleared", []))
    if include_display:
        labels = trait_labels()
        conditions = bond_target_conditions(effects)
    for item in payload["roster"]:
        sid = item["servant_id"]
        if not playable(sid, servants, dictionary):
            continue
        details = meta.get(str(sid), {})
        member = item | presentation(sid, details.get("class"), dictionary) | {"name": servants[sid]["name"]}
        if not include_display:
            roster.append(member)
            continue
        growth = servants[sid]["bondGrowth"]
        points = item.get("points")
        level = item.get("level")
        current_threshold = 0 if level == 0 else (growth[level - 1] if level is not None and 0 < level <= len(growth) else None)
        next_threshold = growth[level] if level is not None and 0 <= level < len(growth) else None
        traits_by_form = {key: form_traits(servants[sid], int(key), cleared) for key in item["forms"]}
        roster.append(member | {
            "forms": {key: servants[sid]["costumes"].get(key, {}).get("name", name)
                      for key, name in item["forms"].items()},
            "distinct_forms": has_distinct_forms(sid, servants[sid], item["forms"], cleared, details),
            "form_traits": {
                key: visible_traits(traits, labels) for key, traits in traits_by_form.items()
            },
            "form_bond_equips": {key: matching_bond_equips(traits, conditions) for key, traits in traits_by_form.items()},
            "form_bond_traits": {
                key: bond_target_labels(traits, conditions, labels)
                for key, traits in traits_by_form.items()
            },
            "current_threshold": current_threshold,
            "next_threshold": next_threshold,
            "remaining_to_9": max(0, growth[8] - points) if len(growth) >= 9 and points is not None else None,
            "remaining_to_10": max(0, growth[9] - points) if len(growth) >= 10 and points is not None else None,
        })
    payload["roster"] = roster
    return {"id": row["id"], "created_at": row["created_at"], **payload}


def json_body():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise InputError("请求须包含 JSON 对象。")
    return body


def extra_limit(region):
    return 4 if region == "JP" else 2


def imported_crowns(tables, snapshot):
    rows = tables.get("userSvtGrand")
    if not isinstance(rows, list):
        return None
    cards = {number(card, "id"): number(card, "svtId")
             for table in ("userSvt", "userSvtStorage") for card in tables.get(table, [])
             if number(card, "id")}
    owned = {row["servant_id"] for row in snapshot["roster"]}
    region = snapshot["region"]
    meta = formation_metadata(region)["servant"]
    dictionary = servant_dictionary(region)
    selected = {}
    for row in rows:
        if not isinstance(row, dict):
            return None
        ref = number(row, "userSvtId")
        sid = cards.get(ref) or number(row, "svtId")
        if ref == 0 and not sid:
            continue
        if sid not in owned:
            return None  # An incomplete export must not erase a working local roster.
        job = presentation(sid, meta.get(str(sid), {}).get("class"), dictionary)["class_id"]
        if not job or (job in selected and selected[job] != sid):
            return None
        selected[job] = sid
    if sum(job > 7 for job in selected) > extra_limit(region):
        return None
    return list(selected.values())


def normalize_export(body):
    try:
        cache = body["cache"]
        tables = cache["replaced"]
        for name in ("userSvt", "userSvtCollection"):
            if not isinstance(tables[name], list):
                raise TypeError
        region = body.get("region")
        if region is None:
            code = tables["userGame"][0]["friendCode"]
            if not isinstance(code, str) or not code.isdecimal() or not (len(code) == 9 or 12 <= len(code) <= 20):
                raise TypeError
            region = "JP" if len(code) == 9 else "CN"
        if region not in ("CN", "JP"):
            raise InputError("请选择国服或日服。")
        master, _, equip_names = master_data(region)
        dictionary = servant_dictionary(region)
        report = build_report(body, region, master, [])
        cards = tables["userSvt"] + tables.get("userSvtStorage", [])
        max_forms = defaultdict(int)
        for card in cards:
            sid = number(card, "svtId")
            max_forms[sid] = max(max_forms[sid], number(card, "limitCount") or 0)
        roster = []
        for row in report["servants"]:
            sid = row["servant_id"]
            if not playable(sid, master, dictionary):
                continue
            info = master.get(sid, {})
            max_form = max_forms[sid]
            forms = {str(form): f"灵基 {form}" for form in range(min(4, max_form) + 1)}
            forms.update(row.pop("costume_names") or {})
            row.pop("bond_bonus_ces")
            roster.append(row | {"forms": forms, "growth_max": len(info.get("bondGrowth", []))})
        held_cards = Counter(number(card, "svtId") for card in cards)
        held_equips = Counter(number(card, "equipId") for card in tables.get("userEquip", []))
        owned = {sid: max(held_cards[sid], held_equips[sid]) for sid in held_cards.keys() | held_equips.keys()
                 if sid is not None and canonical_ce(sid) in equip_names}
        cleared = [number(row, "questId") for row in tables.get("userQuest", []) if number(row, "clearNum")]
        games = tables.get("userGame")
        cost_max = (number(games[0], "costMax")
                    if isinstance(games, list) and games and isinstance(games[0], dict) else None)
        ap_max = (number(games[0], "actMax")
                  if isinstance(games, list) and games and isinstance(games[0], dict) else None)
        item_rows = tables.get("userItem")
        inventory = None
        if isinstance(item_rows, list):
            counts = {number(row, "itemId"): number(row, "num") for row in item_rows if isinstance(row, dict)}
            inventory = {key: counts.get(item_id, 0) for key, item_id in (
                ("gold_apple", 100), ("silver_apple", 101), ("blue_apple", 104), ("copper_apple", 102),
                ("lantern", 1000), ("great_lantern", 1001),
            )}
        return {
            "region": region, "source_time": cache.get("serverTime"),
            "cost_max": cost_max if cost_max is not None and 0 < cost_max <= 999 else None,
            "ap_max": ap_max, "planning_inventory": inventory,
            "roster": roster, "owned_equips": family_inventory(owned), "inventory_v2": True,
            "cleared": [quest for quest in cleared if quest is not None],
        }
    except (KeyError, IndexError, AttributeError, TypeError):
        raise InputError("无法识别该文件。请选择 fgo-stat-exporter 导出的统计 JSON。") from None


@app.get("/api/account")
def account():
    return jsonify(user_state()["snapshot"])


def user_state():
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT 1 FROM user_selection").fetchone() is None:
            legacy = db.execute("SELECT id FROM snapshots ORDER BY id DESC LIMIT 1").fetchone()
            user_id = None
            if legacy:
                user_id = db.execute("INSERT INTO local_users (name, snapshot_id) VALUES (?, ?)",
                                     ("原有账号", legacy["id"])).lastrowid
            db.execute("INSERT INTO user_selection VALUES (1, ?)", (user_id,))
        if db.execute("SELECT 1 FROM demo_account").fetchone() is None:
            create_demo_account(db)
        sync_selected_demo(db)
        users = [dict(row) for row in db.execute("""
            SELECT u.id, u.name, u.snapshot_id, d.user_id IS NOT NULL AS is_demo
            FROM local_users u LEFT JOIN demo_account d ON d.user_id = u.id
            ORDER BY is_demo DESC, u.id
        """)]
        selected = db.execute("SELECT user_id FROM user_selection").fetchone()["user_id"]
        snapshot_id = next((row["snapshot_id"] for row in users if row["id"] == selected), None)
    return {"revision": updates.catalog().get("updated_at"), "users": users, "selected_user_id": selected, "snapshot": snapshot_row(snapshot_id) if snapshot_id else None}


def demo_snapshot(region):
    servants, effects, _ = master_data(region)
    dictionary = servant_dictionary(region)
    roster = []
    for sid, servant in servants.items():
        growth = servant["bondGrowth"]
        if not playable(sid, servants, dictionary):
            continue
        roster.append({
            "servant_id": sid, "name": servant["name"], "growth_max": len(growth),
            "forms": {str(i): f"灵基 {i}" for i in range(5)} |
                     {key: costume["name"] for key, costume in servant["costumes"].items()},
            **bond_progress({"svtId": sid, "friendshipRank": 0, "friendship": 0,
                             "friendshipExceedCount": 0}, growth),
        })
    return {
        "region": region, "source_time": None, "roster": roster, "cleared": [],
        "owned_equips": {ce: 1 for ce, mlb, support in effects if mlb and not support},
        "inventory_v2": True, "demo_revision": updates.catalog().get("updated_at"),
    }


def sync_selected_demo(db):
    revision = updates.catalog().get("updated_at")
    if not revision:
        return
    row = db.execute("""
        SELECT u.id, u.snapshot_id, s.payload FROM user_selection selection
        JOIN demo_account d ON d.user_id = selection.user_id
        JOIN local_users u ON u.id = d.user_id JOIN snapshots s ON s.id = u.snapshot_id
    """).fetchone()
    if row is None:
        return
    saved = json.loads(row["payload"])
    if saved.get("demo_revision") == revision:
        return
    refreshed = demo_snapshot(saved["region"])
    existing = {item["servant_id"]: item for item in saved["roster"]}
    refreshed["roster"] = [
        (item | existing[item["servant_id"]] | {"forms": item["forms"], "growth_max": item["growth_max"]})
        if item["servant_id"] in existing else item for item in refreshed["roster"]
    ]
    save_user_snapshot(db, row, refreshed)


def create_demo_account(db):
    name = "全从者测试账号"
    suffix = 2
    while db.execute("SELECT 1 FROM local_users WHERE name = ?", (name,)).fetchone():
        name = f"全从者测试账号 {suffix}"
        suffix += 1
    user_id = db.execute("INSERT INTO local_users (name) VALUES (?)", (name,)).lastrowid
    save_user_snapshot(db, {"id": user_id, "snapshot_id": None}, demo_snapshot("JP"))
    db.execute("INSERT INTO demo_account VALUES (1, ?)", (user_id,))
    db.execute("UPDATE user_selection SET user_id = ? WHERE user_id IS NULL", (user_id,))


@app.post("/api/users/<int:user_id>/demo-region")
def select_demo_region(user_id):
    region = json_body().get("region")
    if region not in ("CN", "JP"):
        raise InputError("请选择国服或日服。")
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        current = db.execute("""
            SELECT u.snapshot_id, json_extract(s.payload, '$.region') AS region
            FROM demo_account d JOIN local_users u ON u.id = d.user_id
            JOIN snapshots s ON s.id = u.snapshot_id WHERE u.id = ?
        """, (user_id,)).fetchone()
        if current is None:
            raise InputError("只有全从者测试账号可以切换区服。")
        if current["region"] != region:
            db.execute("INSERT OR REPLACE INTO demo_inactive_snapshots VALUES (?, ?)",
                       (current["region"], current["snapshot_id"]))
            saved = db.execute("SELECT snapshot_id FROM demo_inactive_snapshots WHERE region = ?", (region,)).fetchone()
            if saved:
                db.execute("UPDATE local_users SET snapshot_id = ? WHERE id = ?", (saved["snapshot_id"], user_id))
                db.execute("DELETE FROM demo_inactive_snapshots WHERE region = ?", (region,))
            else:
                save_user_snapshot(db, {"id": user_id, "snapshot_id": None}, demo_snapshot(region))
        db.execute("UPDATE user_selection SET user_id = ?", (user_id,))
    return jsonify(user_state())


@app.get("/api/users")
def list_users():
    return jsonify(user_state())


@app.get("/api/game-data/view")
def updated_view():
    state = user_state()
    history = request.args.get("history", type=int)
    if history is not None:
        state["snapshot"] = snapshot_row(history)
    return jsonify(state=state, equips=equip_catalog().get_json(), servants=servant_catalog().get_json())


@app.get("/api/game-data")
def game_data_status():
    return jsonify(updates.status())


@app.post("/api/game-data/update")
def refresh_game_data():
    return jsonify(updates.start(warm_projections)), 202


@app.post("/api/game-data/cache-images")
def cache_game_images():
    return jsonify(updates.start_images(app.config["THUMBNAIL_CACHE"])), 202


@app.post("/api/users")
def create_user():
    name = json_body().get("name")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
        raise InputError("请输入 1 至 80 个字符的用户名称。")
    user_state()
    try:
        with database() as db:
            user_id = db.execute("INSERT INTO local_users (name) VALUES (?)", (name.strip(),)).lastrowid
            db.execute("UPDATE user_selection SET user_id = ?", (user_id,))
    except sqlite3.IntegrityError:
        raise InputError("该用户名称已存在。") from None
    return jsonify(user_state()), 201


@app.post("/api/users/<int:user_id>/select")
def select_user(user_id):
    with database() as db:
        if not db.execute("SELECT 1 FROM local_users WHERE id = ?", (user_id,)).fetchone():
            raise InputError("本地用户不存在。")
        db.execute("UPDATE user_selection SET user_id = ?", (user_id,))
    return jsonify(user_state())


@app.post("/api/users/<int:user_id>/delete")
def delete_user(user_id):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        user = db.execute("SELECT snapshot_id FROM local_users WHERE id = ?", (user_id,)).fetchone()
        if user is None:
            raise InputError("本地用户不存在。")
        if db.execute("SELECT 1 FROM demo_account WHERE user_id = ?", (user_id,)).fetchone():
            raise InputError("全从者测试账号不能删除。")
        replacement = db.execute("""
            SELECT id FROM local_users WHERE id != ?
            ORDER BY snapshot_id IS NULL, id LIMIT 1
        """, (user_id,)).fetchone()
        db.execute("UPDATE user_selection SET user_id = ? WHERE user_id = ?",
                   (replacement["id"] if replacement else None, user_id))
        db.execute("DELETE FROM local_users WHERE id = ?", (user_id,))
        db.execute("""
            DELETE FROM snapshots WHERE id = ?
            AND NOT EXISTS (SELECT 1 FROM plans WHERE snapshot_id = snapshots.id)
        """, (user["snapshot_id"],))
    return jsonify(user_state())


def save_user_snapshot(db, user, snapshot):
    snapshot_id = user["snapshot_id"]
    payload = json.dumps(snapshot, ensure_ascii=False)
    if snapshot_id is not None:
        stored = db.execute("SELECT payload FROM snapshots WHERE id = ?", (snapshot_id,)).fetchone()
        if stored is not None and json.loads(stored["payload"]) == snapshot:
            return snapshot_id
    now = datetime.now(timezone.utc).isoformat()
    # Saved plans keep their original calculation inputs.
    if snapshot_id is None or db.execute("SELECT 1 FROM plans WHERE snapshot_id = ? LIMIT 1", (snapshot_id,)).fetchone():
        snapshot_id = db.execute(
            "INSERT INTO snapshots (created_at, payload) VALUES (?, ?)",
            (now, payload),
        ).lastrowid
        if user["snapshot_id"] is not None:
            db.execute("""
                INSERT INTO desktop_settings
                SELECT ?, region, kind, payload FROM desktop_settings WHERE snapshot_id = ?
            """, (snapshot_id, user["snapshot_id"]))
        db.execute("UPDATE local_users SET snapshot_id = ? WHERE id = ?", (snapshot_id, user["id"]))
    else:
        db.execute("UPDATE snapshots SET created_at = ?, payload = ? WHERE id = ?", (now, payload, snapshot_id))
    return snapshot_id


@app.post("/api/imports")
def import_account():
    user_id = request.args.get("user_id", type=int)
    if user_id is None:
        raise InputError("请先新建或选择本地用户，再导入统计 JSON。")
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        user = db.execute("SELECT * FROM local_users WHERE id = ?", (user_id,)).fetchone()
        if user is None:
            raise InputError("本地用户不存在。")
        if db.execute("SELECT 1 FROM demo_account WHERE user_id = ?", (user_id,)).fetchone():
            raise InputError("全从者测试账号不能导入统计。")
        body = json_body()
        snapshot = normalize_export(body)
        crowns = imported_crowns(body["cache"]["replaced"], snapshot)
        snapshot_id = save_user_snapshot(db, user, snapshot)
        if crowns is not None:
            db.execute("INSERT OR REPLACE INTO desktop_settings VALUES (?, ?, ?, ?)",
                       (snapshot_id, snapshot["region"], "crowns", json.dumps(crowns)))
    return jsonify(snapshot_row(snapshot_id) | {"crowns_imported": crowns is not None})


@app.post("/api/users/<int:user_id>/bond")
def revise_account(user_id):
    body = json_body()
    expected = integer(body.get("snapshot_id"), "账号数据编号", 1, 2**31 - 1)
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        record = db.execute("""
            SELECT u.id, u.snapshot_id, s.payload FROM local_users u
            JOIN snapshots s ON s.id = u.snapshot_id WHERE u.id = ?
        """, (user_id,)).fetchone()
        if record is None or record["snapshot_id"] != expected:
            raise InputError("当前用户数据已变更，请重新打开羁绊编辑。")
        snapshot = json.loads(record["payload"])
        edit_bond(snapshot, body)
        snapshot_id = save_user_snapshot(db, record, snapshot)
    return jsonify(snapshot_row(snapshot_id))


def edit_bond(snapshot, edit):
    servants, _, _ = master_data(snapshot["region"])
    sid = integer(edit.get("id"), "从者 ID", 1, 2**31 - 1)
    row = next((item for item in snapshot["roster"] if item["servant_id"] == sid), None)
    growth = servants.get(sid, {}).get("bondGrowth", [])
    if row is None or not growth:
        raise InputError("该从者缺少羁绊资料。")
    base_cap = min(len(growth), 5 if sid == 800100 else 10)
    cap = integer(edit.get("cap"), "已解锁上限", base_cap, min(16, len(growth)))
    rank = integer(edit.get("level"), "当前羁绊等级", 0, cap)
    current_threshold = growth[rank - 1] if rank else 0
    points = current_threshold
    if rank < cap:
        next_threshold = growth[rank]
        remaining = integer(edit.get("remaining"), "距离下一级所需羁绊", 0, next_threshold - current_threshold)
        points = next_threshold - remaining
    if points > growth[cap - 1]:
        raise InputError("该进度超过已解锁上限。")
    row.update(bond_progress({
        "svtId": sid, "friendshipRank": bisect_right(growth, points, hi=cap),
        "friendship": points, "friendshipExceedCount": cap - base_cap,
    }, growth))


@app.get("/api/equips")
def equip_catalog():
    region = request.args.get("region")
    if region not in ("CN", "JP"):
        raise InputError("请选择国服或日服。")
    _, effects, equips = master_data(region)
    faces = bundled_faces() | {
        int(key): url for key, url in updates.catalog().get("regions", {}).get(region, {}).get("equip_faces", {}).items()
        if int(key) != 9311450
    }
    effects = planning_effects(effects)
    active_ids = {ce for ce, _, _ in effects}
    prices = formation_metadata(region)["equip"]
    labels = trait_labels()

    return jsonify([{"id": key, "name": name, "face": faces.get(key),
                     "cost": prices.get(str(key), {}).get("cost"),
                     "bonus": equip_bond_summary(key, effects, labels, False),
                     "aid_bonus": equip_bond_summary(key, effects, labels, True),
                     "bond_effect": equip_bond_summary(key, effects, labels),
                     "support_allowed": support_ce_allowed(key, effects)}
                    for key, name in equips.items() if key in active_ids])


def visible_traits(traits, labels):
    return [labels[trait] for trait in sorted(traits)
            if trait in labels and labels[trait].casefold() != "canbeinbattle"]


def bond_target_conditions(effects):
    cards = defaultdict(set)
    for (ce_id, mlb, _), entries in planning_effects(effects).items():
        if mlb:
            for effect, groups, partial in entries:
                if (groups or partial) and (effect["percent"] > 0 or effect["flat_points"] > 0):
                    cards[ce_id].add((tuple(tuple(sorted(group)) for group in groups), frozenset(partial)))
    return cards


def bond_condition_label(alternatives, labels):
    def trait_order(trait):
        return not labels.get(abs(trait), "").startswith("属性:"), abs(trait)

    def group_label(group):
        parts = []
        for trait in sorted(group, key=trait_order):
            name = "所罗门" if abs(trait) == 2801200 else labels.get(abs(trait), f"特性 {abs(trait)}")
            if name.casefold() == "canbeinbattle":
                continue
            if name.startswith(("属性:", "性别:", "副属性:")):
                name = name.split(":", 1)[1]
            parts.append(("非" if trait < 0 else "") + name)
        return "-".join(parts)

    parts = dict.fromkeys(group_label(group) for group in sorted(
        alternatives, key=lambda group: sorted(map(trait_order, group))
    ))
    return "/".join(part for part in parts if part)


def equip_bond_summary(ce_id, effects, labels, side=None):
    def lines(support):
        for effect, groups, partial in effects.get((ce_id, True, support), ()):
            alternatives = groups or [(trait,) for trait in partial]
            condition = bond_condition_label(alternatives, labels)
            target = condition or "全体"
            if effect["scope"] == "wearer":
                target = f"装备者（{condition}）" if condition else "装备者"
            wearer = set(effect["wearer_traits"])
            if effect["wearer_trait"]:
                wearer.add(effect["wearer_trait"])
            if wearer:
                target += f"（装备者需满足 {bond_condition_label([(trait,) for trait in wearer], labels)}）"
            amount = ""
            if effect["percent"]:
                amount += f"+{effect['percent']:g}%"
            if effect["flat_points"]:
                amount += f"+{effect['flat_points']}点"
            yield target, amount

    if side is not None:
        return " · ".join(target + amount for target, amount in lines(side)) or "无加成"
    own, support = list(lines(False)), list(lines(True))
    own_text = " · ".join(target + amount for target, amount in own)
    if own == support:
        return own_text
    if len(own) == len(support) == 1 and own[0][0] == support[0][0]:
        return f"{own_text}(作为助战{support[0][1]})"
    support_text = " · ".join(target + amount for target, amount in support)
    return f"{own_text or '自带无加成'}(作为助战{support_text or '无加成'})"


def matching_bond_equips(traits, conditions):
    return [ce_id for ce_id, entries in sorted(conditions.items()) if any(
        any(matches(traits, group, require_all=True) for group in groups)
        if groups else matches(traits, partial, require_all=False)
        for groups, partial in entries
    )]


def bond_target_labels(traits, conditions, labels):
    highlighted = []
    for ce_id, entries in sorted(conditions.items()):
        if not any(
            any(matches(traits, group, require_all=True) for group in groups)
            if groups else matches(traits, partial, require_all=False)
            for groups, partial in entries
        ):
            continue
        if ce_id == 9408990 and 2801200 in traits and any((2801200,) in groups for groups, _ in entries):
            highlighted.append("『混沌-七骑士从者』")
            continue
        alternatives = {group for groups, partial in entries
                        for group in (groups or tuple((trait,) for trait in partial))}
        if ce_id == 9408990:
            alternatives.discard((2801200,))
        label = bond_condition_label(alternatives, labels)
        if label:
            highlighted.append(label)
    return highlighted


@app.get("/api/servants")
def servant_catalog():
    region = request.args.get("region")
    if region not in ("CN", "JP"):
        raise InputError("请选择国服或日服。")
    servants, effects, _ = master_data(region)
    meta = formation_metadata(region)["servant"]
    dictionary = servant_dictionary(region)
    labels = trait_labels()
    conditions = bond_target_conditions(effects)
    catalog = []
    for sid, row in servants.items():
        if not playable(sid, servants, dictionary):
            continue
        forms = {str(i): f"灵基 {i}" for i in range(5)} | {
            key: costume["name"] for key, costume in row["costumes"].items()
        }
        catalog.append({
            "id": sid, "name": row["name"], **presentation(sid, meta.get(str(sid), {}).get("class"), dictionary),
            "forms": forms,
            "form_bond_equips": {key: matching_bond_equips(form_traits(row, int(key), set()), conditions)
                                 for key in forms},
            "form_bond_traits": {key: bond_target_labels(form_traits(row, int(key), set()), conditions, labels)
                                 for key in forms},
        })
    return jsonify(catalog)


def crown_roster(body, roster, region="CN"):
    if body.get("multi_grand") is not True:
        return None
    ids = body.get("grand_ids", [])
    limit = extra_limit(region)
    if not isinstance(ids, list) or len(ids) > 7 + limit or any(type(i) is not int or i not in roster for i in ids):
        raise InputError(f"冠位名单须从当前账号选择，最多 {7+limit} 位。")
    classes = set()
    for sid in ids:
        job = class_group(roster[sid].get("class_id"))
        if not job or job < 1:
            raise InputError("冠位从者缺少职阶资料。")
        if job in classes:
            raise InputError("同一职阶只能指定一位冠位从者，Extra 也不可重复。")
        classes.add(job)
    if sum(job > 7 for job in classes) > limit:
        raise InputError(f"Extra 职阶合计最多指定 {limit} 位冠位从者。")
    return frozenset(ids)


def parse_scenario(body, snapshot, *, trait_cache=None, cleared=None):
    if body.get("multi_grand") is True and body.get("grand_battle") is True:
        raise InputError("冠位战与终章不能同时开启。")
    quest = body.get("quest")
    if not isinstance(quest, dict):
        raise InputError("请填写关卡基础羁绊。")
    base = integer(quest.get("base"), "基础羁绊", 0, 1_000_000)
    ap = integer(quest.get("ap", 0), "每场 AP", 0, 999)
    seconds = integer(quest.get("seconds", 0), "每场秒数", 0, 86_400)
    teapots = integer(body.get("teapots", 0), "星见茶壶数量", 0, 10_000)
    lanterns = integer(body.get("lanterns", 0), "普通解锁道具数量", 0, 1000)
    great_lanterns = integer(body.get("great_lanterns", 0), "16 级解锁道具数量", 0, 1000)
    roster = {row["servant_id"]: row for row in snapshot["roster"]}
    servants, effects, equips = master_data(snapshot["region"])
    slots = body.get("slots")
    if not isinstance(slots, list) or len(slots) != 6:
        raise InputError("队伍须包含六个位置，可留空。")
    party, owned, equipped = [], set(), set()
    support_equipped = set()
    support_count = 0
    crowns = crown_roster(body, roster, snapshot["region"])
    own_grand = 0
    allowed_jobs = grand_classes(body, InputError)
    single_ids = (crown_roster(body | {"multi_grand":True}, roster, snapshot["region"])
                  if allowed_jobs and "grand_ids" in body else None)
    for index, slot in enumerate(slots):
        if slot is None:
            continue
        if not isinstance(slot, dict):
            raise InputError("队伍位置格式无效。")
        support_type = slot.get("support_type", "own")
        if support_type not in ("own", "friend", "guest"):
            raise InputError("助战类型未知。")
        support = support_type != "own"
        support_count += support
        anonymous = support and slot.get("id") == 0
        sid = integer(slot.get("id"), "从者 ID", 0 if anonymous else 1, 2**31 - 1)
        servant = servants.get(sid)
        if (servant is None and not anonymous) or (not support and sid not in roster):
            raise InputError(f"位置 {index + 1} 的从者资料不可用。")
        if allowed_jobs and not anonymous:
            job = roster.get(sid, {}).get("class_id")
            if job is None:
                region = snapshot["region"]
                info = formation_metadata(region)["servant"].get(str(sid), {})
                job = presentation(sid, info.get("class"), servant_dictionary(region))["class_id"]
            if class_group(job) not in allowed_jobs:
                raise InputError(f"位置 {index+1} 的从者不符合冠位战职阶限制。")
        if not support:
            if sid in owned:
                raise InputError("同一自出从者只能编入一个位置。")
            owned.add(sid)
        form = integer(slot.get("form", 0), "灵基或灵衣", 0, 2**31 - 1)
        forms = {str(i) for i in range(5)} | set((servant or {}).get("costumes", {})) if support else roster[sid]["forms"]
        finale_mash = sid == MASH and crowns is not None
        if finale_mash and form not in MASH_FIVE:
            form = finale_form(form)
        if str(form) not in forms and not (finale_mash and form == MASH_FIVE[0]):
            raise InputError(f"位置 {index + 1} 的灵基或灵衣不可用。")
        grand = slot.get("grand") is True
        if crowns is not None and not support:
            if grand and sid not in crowns:
                raise InputError("只有名单内的自出冠位从者可使用额外礼装槽。")
            grand = sid in crowns
        if single_ids is not None and grand and not support and sid not in single_ids:
            raise InputError("自出冠位必须在账号冠位名单中。")
        own_grand += grand and not support
        extra = integer(slot.get("extra_ce_id", 0), "冠位礼装 ID", 0, 2**31 - 1)
        if extra and crowns is None and body.get("grand_battle") is not True:
            raise InputError("普通战没有额外礼装槽。")
        if extra and support and crowns is not None and body.get("double_support", True) is not True:
            raise InputError("当前终章设置只允许一张助战礼装。")
        if extra and not grand:
            raise InputError("只有冠位从者可以使用额外礼装槽。")
        slot_effects = []
        for raw, is_extra in ((slot.get("ce_id", 0), False), (extra, True)):
            ce_id = canonical_ce(integer(raw, "礼装 ID", 0, 2**31 - 1))
            if not ce_id:
                continue
            if ce_id not in equips:
                raise InputError("礼装未收录在当前区服资料。")
            if not support:
                inventory = snapshot["owned_equips"]
                if ce_id in equipped:
                    raise InputError(f"自出队伍不能重复装备「{equips[ce_id]}」。")
                preview = (snapshot["region"] == "CN" and body.get("multi_grand") is True
                           and ce_id == HEROIC_PINNACLE_MASH)
                if inventory is not None and not inventory.get(str(ce_id), 0) and not preview:
                    raise InputError(f"账号未持有礼装「{equips[ce_id]}」。")
                equipped.add(ce_id)
            else:
                if ce_id in support_equipped:
                    raise InputError(f"助战不能重复装备「{equips[ce_id]}」。")
                support_equipped.add(ce_id)
            slot_effects.extend(
                (effect | {"extra": is_extra}, groups, partial)
                for effect, groups, partial in effects.get((ce_id, True, support), [])
                if not anonymous or (effect["scope"] == "party" and not effect["wearer_traits"] and not effect["wearer_trait"])
            )
        traits = set()
        if not anonymous:
            if trait_cache is None:
                trait_cache, cleared = {}, set(snapshot["cleared"])
            if (sid, form) not in trait_cache:
                trait_cache[sid, form] = form_traits(servant, form, cleared)
            traits = trait_cache[sid, form]
        party.append({
            "index": index, "id": sid, "name": "助战" if anonymous else servant["name"], "support": support,
            "traits": traits,
            "effects": slot_effects, "finale_mash": finale_mash and not support,
            "event_rate": integer(slot.get("event_rate", 0), "活动加成（千分值）", 0, 10_000),
            "event_flat": integer(slot.get("event_flat", 0), "固定活动羁绊", 0, 1_000_000),
        })
    if support_count > 1:
        raise InputError("普通编队最多安排一位助战或剧情支援。")
    if len(owned) > 5:
        raise InputError("最多编入五位自出从者。")
    if crowns is None and own_grand > 1:
        raise InputError("最多指定一位自出冠位从者。")
    goal_rows = body.get("goals", [])
    if not isinstance(goal_rows, list) or len(goal_rows) > 6:
        raise InputError("每个方案最多设置六个目标。")
    goals = {}
    for goal in goal_rows:
        if not isinstance(goal, dict):
            raise InputError("目标格式无效。")
        sid = integer(goal.get("id"), "目标从者 ID", 1, 2**31 - 1)
        target = integer(goal.get("level"), "目标羁绊等级", 1, 16)
        if sid not in owned or sid in goals:
            raise InputError("每位目标从者都须在自出队伍中，且只能设置一次。")
        if target > len(servants[sid]["bondGrowth"]):
            raise InputError(f"「{servants[sid]['name']}」缺少目标等级的区服门槛。")
        goals[sid] = target
    return party, goals, roster, servants, base, ap, seconds, teapots, lanterns, great_lanterns


def theoretical_band(party, state, base, teapot, bond15):
    support_front = sum(1 for row in party if row["index"] < 3 and row["support"])
    mash_bonus = any(row.get("finale_mash") for row in party)
    bond15_sources = [row["name"] for row in party if not row["support"]
                      and (state[row["id"]].get("bond15_override") or (state[row["id"]]["level"] or 0) >= 15)]
    results = []
    for target in party:
        if target["support"]:
            continue
        position = (200 * (target["index"] < 3) + 40 * support_front)
        rate = target["event_rate"]
        flat = target["event_flat"]
        lines = []
        if rate or flat:
            lines.append({"label": "关卡或活动加成", "rate": rate, "flat": flat})
        if mash_bonus:
            rate += MASH_PASSIVE
            lines.append({"label": "终章 · 玛修", "rate": MASH_PASSIVE, "flat": 0})
        if bond15:
            for source in bond15_sources:
                rate += 250
                lines.append({"label": f"梦火指引 · {source}", "rate": 250, "flat": 0})
        for wearer in party:
            for effect, groups, partial in wearer["effects"]:
                if effect["scope"] == "wearer" and wearer is not target:
                    continue
                if not matches(wearer["traits"], effect["wearer_traits"], require_all=False):
                    continue
                required = effect["wearer_trait"]
                if required and not matches(wearer["traits"], [required], require_all=False):
                    continue
                matched_groups = [g for g in groups if matches(target["traits"], g, require_all=True)]
                matched = bool(matched_groups) if groups else matches(target["traits"], partial, require_all=False)
                if matched:
                    increment = round(effect["percent"] * 10)
                    rate += increment
                    flat += effect["flat_points"]
                    lines.append({"label": effect["name"], "rate": increment, "flat": effect["flat_points"],
                                  "ce_id": effect["ce_id"], "position": wearer["index"], "extra": effect.get("extra", False),
                                  "matched_traits": sorted(target["traits"] & (
                                      set().union(*matched_groups) if groups else partial
                                  ))})
        after_position = base * (1000 + position) // 1000
        after_rates = after_position * (1000 + min(rate, 5000)) // 1000
        multiplier = 2 if teapot else 1
        points = (after_rates + flat) * multiplier
        results.append({
            "id": target["id"], "name": target["name"], "base": base, "position_rate": position,
            "after_position": after_position, "total_rate": min(rate, 5000), "after_rates": after_rates,
            "flat": flat, "multiplier": multiplier, "theoretical": points,
            "effects": lines,
        })
    return results


def active_band(party, state, base, teapot, bond15):
    results = theoretical_band(party, state, base, teapot, bond15)
    for gain in results:
        current = state[gain["id"]]
        cap, points = current["cap_points"], current["points"]
        gain["credited"] = (0 if current.get("bond15_full") else
                            None if cap is None or points is None else
                            min(gain["theoretical"], max(0, cap - points)))
    return results


def bond15_overrides(body, roster):
    raw = body.get("bond15_overrides", {})
    if not isinstance(raw, dict):
        raise InputError("羁绊 15 配置无效。")
    allowed = {str(sid) for sid, progress in roster.items() if progress["level"] == 15}
    if any(sid not in allowed or type(full) is not bool for sid, full in raw.items()):
        raise InputError("只可配置账号内当前羁绊 15 的从者，并明确是否已满。")
    return {int(sid): full for sid, full in raw.items()}


def progress_state(body, roster, servants, ids):
    state = {}
    overrides = bond15_overrides(body, roster)
    for sid in ids:
        progress = roster[sid]
        growth = servants[sid]["bondGrowth"]
        cap = progress["unlocked_cap"]
        if overrides.get(sid) is False and cap == 15 and len(growth) >= 16:
            cap = 16
        state[sid] = {
            "level": progress["level"], "points": progress["points"], "cap": cap,
            "cap_points": growth[cap - 1] if cap and cap <= len(growth) else None,
            "bond15_override": sid in overrides, "bond15_full": overrides.get(sid, False),
        }
    return state


def fixed_equips(body):
    # Reservations occupy the ordinary slot. Only owned servants consume party COST.
    fixed = body.get("fixed_costs", {})
    if not isinstance(fixed, dict) or set(fixed) - set(map(str, range(1, 7))):
        raise InputError("固定礼装位置无效。")
    for key, cost in fixed.items():
        slot = body["slots"][int(key) - 1]
        if not slot or slot.get("ce_id"):
            raise InputError(f"位置 {key} 的固定礼装必须独占普通礼装槽。")
        integer(cost, "固定礼装 COST", 0, 99)
    return fixed


def simulate(body, snapshot):
    party, goals, roster, servants, base, ap, seconds, teapots, lanterns, great = parse_scenario(body, snapshot)
    fixed_equips(body)
    bond15 = body.get("bond15", True) is True
    state = progress_state(body, roster, servants, [row["id"] for row in party if not row["support"]])
    initial = active_band(party, state, base, teapots > 0, bond15)
    stages, total, used_teapots = [], 0, 0
    status = "complete" if goals else "preview"
    reason = None
    for _ in range(130):
        pending = {sid: goal for sid, goal in goals.items() if (state[sid]["level"] or 0) < goal}
        if not pending:
            break
        if any(state[sid]["bond15_full"] for sid in pending):
            status, reason = "blocked", "有目标从者在羁绊 15 配置中标为已满，无法继续获得羁绊。"
            break
        if any(state[sid]["cap_points"] is None or state[sid]["points"] is None for sid in pending):
            status, reason = "blocked", "目标从者缺少当前羁绊或已解锁上限，无法估算剩余场次。"
            break
        for sid in pending:
            entry = state[sid]
            if entry["points"] < entry["cap_points"]:
                continue
            cap = entry["cap"]
            growth = servants[sid]["bondGrowth"]
            if cap < 10 or cap >= len(growth) or (cap == 15 and not great) or (cap < 15 and not lanterns):
                continue
            entry["cap"] += 1
            entry["cap_points"] = growth[cap]
            if cap == 15:
                great -= 1
            else:
                lanterns -= 1
            stages.append({
                "kind": "unlock", "id": sid, "name": servants[sid]["name"], "level": entry["cap"],
                "item": "16 级解锁道具" if cap == 15 else "普通解锁道具",
            })
        blocked = [servants[sid]["name"] for sid in pending if state[sid]["points"] >= state[sid]["cap_points"]]
        if blocked:
            status, reason = "blocked", f"{'、'.join(blocked)}已触顶，需要先解锁或调整目标。"
            break
        gains = active_band(party, state, base, teapots > 0, bond15)
        distances = []
        for gain in gains:
            sid = gain["id"]
            entry = state[sid]
            growth = servants[sid]["bondGrowth"]
            if not gain["theoretical"] or not gain["credited"]:
                continue
            checkpoints = [(entry["cap_points"], "触及当前上限")]
            if sid in pending:
                checkpoints.append((growth[pending[sid] - 1], "达到目标"))
            if bond15 and (entry["level"] or 0) < 15 and len(growth) >= 15:
                checkpoints.append((growth[14], "获得羁绊 15 加成"))
            for threshold, label in checkpoints:
                if threshold > entry["points"]:
                    runs = (threshold - entry["points"] + gain["theoretical"] - 1) // gain["theoretical"]
                    distances.append((runs, f"{gain['name']} · {label}"))
        if not distances or all(not gain["credited"] for gain in gains if gain["id"] in pending):
            status, reason = "blocked", "当前编队无法让目标获得羁绊。"
            break
        if teapots:
            distances.append((teapots, "星见茶壶用完"))
        runs = min(distance for distance, _ in distances)
        total += runs
        events = [event for distance, event in distances if distance == runs]
        if teapots:
            teapots -= runs
            used_teapots += runs
        outputs = []
        for gain in gains:
            sid = gain["id"]
            entry = state[sid]
            if gain["credited"] is None:
                outputs.append({"id": sid, "name": gain["name"], "credited": None})
                continue
            if entry["bond15_full"]:
                outputs.append({"id": sid, "name": gain["name"], "credited": 0})
                continue
            awarded = min(entry["cap_points"] - entry["points"], runs * gain["theoretical"])
            awarded = max(0, awarded)
            entry["points"] += awarded
            rank = sum(n <= entry["points"] for n in servants[sid]["bondGrowth"])
            entry["level"] = max(entry["level"] or 0, min(entry["cap"], rank))
            outputs.append({"id": sid, "name": gain["name"], "credited": awarded})
        stages.append({
            "kind": "run", "runs": runs, "end_run": total, "ap": runs * ap, "seconds": runs * seconds,
            "teapot": gains[0]["multiplier"] == 2, "events": events, "servants": outputs,
        })
    else:
        status, reason = "blocked", "阶段超过计算范围。"
    return {
        "status": status, "reason": reason, "per_run": initial, "stages": stages,
        "runs": total, "ap": total * ap, "seconds": total * seconds, "teapots_used": used_teapots,
        "cap_model": "触顶当场按当前门槛截断估算，溢出行为待实战验证。",
    }


def scenario_and_snapshot():
    body = json_body()
    snapshot_id = integer(body.get("snapshot_id"), "快照编号", 1, 2**31 - 1)
    snapshot = snapshot_row(snapshot_id, include_display=False)
    if snapshot is None:
        raise InputError("账号快照不存在，请重新导入。")
    return body, snapshot


@app.post("/api/settings/<kind>")
def desktop_settings(kind):
    body, snapshot = scenario_and_snapshot()
    value = body.get("value")
    if not isinstance(value, list) or body.get("region") != snapshot["region"]:
        raise InputError("账号或区服已变化，请重新载入。")
    if kind == "crowns":
        crown_roster({"multi_grand": True, "grand_ids": value},
                     {row["servant_id"]: row for row in snapshot["roster"]}, snapshot["region"])
    elif kind == "routes":
        if any(not isinstance(x, dict) or not isinstance(x.get("name"), str)
               or not isinstance(x.get("plan"), dict) or not isinstance(x.get("scenario"), dict)
               for x in value):
            raise InputError("终章方案格式无效。")
    elif kind == "presets":
        if any(not isinstance(item, dict) or not isinstance(item.get("name"), str)
               or not isinstance(item.get("settings"), dict) or not isinstance(item.get("filters"), dict)
               or not isinstance(item.get("locks"), list) or len(item["locks"]) != 6 for item in value):
            raise InputError("组队预设格式无效。")
    else:
        abort(404)
    with database() as db:
        db.execute("INSERT OR REPLACE INTO desktop_settings VALUES (?, ?, ?, ?)",
                   (snapshot["id"], snapshot["region"], kind, json.dumps(value, ensure_ascii=False)))
    return jsonify(ok=True)


def party_costs(body, party, meta, servants):
    fixed = fixed_equips(body)
    costs = [0]*6
    for r in party:
        if r["support"]:
            continue
        i = r["index"]
        slot = body["slots"][i]
        sid = r["id"]
        info = meta["servant"].get(str(sid))
        if not info:
            raise InputError("缺少从者 COST 数据。")
        form = str(slot.get("form",0))
        costume = servants[sid]["costumes"].get(form)
        forms = info["forms"]
        cost = forms.get(form, info["cost"])
        if costume:
            cost = forms.get(str(costume["id"]), cost)
        if r["finale_mash"]:
            cost = 16
        if not slot.get("ce_id"):
            cost += integer(fixed.get(str(i+1),0), "固定礼装费用",0,99)
        for key in ("ce_id","extra_ce_id"):
            if not slot.get(key) or (key=="extra_ce_id" and (body.get("multi_grand") or body.get("grand_battle"))):
                continue
            ce = meta["equip"].get(str(canonical_ce(slot[key])))
            if ce is None:
                raise InputError("缺少礼装 COST 数据。")
            cost += ce["cost"]
        costs[i] = cost
    return costs


@app.post("/api/preview")
def preview():
    body, snapshot = scenario_and_snapshot()
    party, _, roster, servants, base, _, _, tea, _, _ = parse_scenario(body | {"goals":[]}, snapshot)
    ids = [r["id"] for r in party if not r["support"]]
    state = progress_state(body, roster, servants, ids)
    meta = formation_metadata(snapshot["region"])
    costs = party_costs(body, party, meta, servants)
    gains = active_band(party, state, base, bool(tea), body.get("bond15",True))
    deltas = {}
    if "compare_slot" in body:
        index = integer(body["compare_slot"], "礼装位置",0,5)
        key = "extra_ce_id" if body.get("extra") else "ce_id"
        slots = body["slots"]
        if slots[index] and base:
            baseline = sum(g["theoretical"] for g in gains)
            _, effects, _ = master_data(snapshot["region"])
            for card in {0} | {ce for ce, mlb, _ in planning_effects(effects) if mlb}:
                trial = slots.copy()
                trial[index] = slots[index] | {key:card}
                try:
                    rows = parse_scenario(body | {"goals":[], "slots":trial}, snapshot)[0]
                except InputError:
                    continue
                projection = theoretical_band(rows, state, base, bool(tea), body.get("bond15",True))
                deltas[str(card)] = sum(g["theoretical"] for g in projection)-baseline
    return jsonify(per_run=gains, costs=costs, cost=sum(costs), deltas=deltas)


@app.post("/api/calculate")
def calculate():
    body, snapshot = scenario_and_snapshot()
    return jsonify(simulate(body, snapshot))


def formation_metadata(region):
    meta = updates.catalog().get("regions", {}).get(region, {}).get("metadata") or _bundled_metadata(region)
    key = str(HEROIC_PINNACLE_MASH)
    if region == "CN" and key not in meta["equip"]:
        return meta | {"equip": meta["equip"] | {key: {"cost": 9}}}
    return meta


@lru_cache
def _bundled_metadata(region):
    return read_json(DATA / f"{region}-formation.json")


@app.post("/api/long-plan")
@tracked
def long_plan():
    from bond_long import plan
    body, snapshot = scenario_and_snapshot()
    if snapshot["region"] == "CN":
        scenario = body.get("scenario")
        if not isinstance(scenario, dict) or not isinstance(scenario.get("goals", []), list):
            raise InputError("终章规划设置无效。")
        for goal in scenario.get("goals", []):
            if isinstance(goal, dict):
                integer(goal.get("level"), "国服目标羁绊", 1, 15)
        body = body | {"scenario": scenario | {"great_lanterns": 0, "bond15_overrides": {}}}
        snapshot = snapshot | {"roster": [
            r | {"unlocked_cap": min(15, r["unlocked_cap"])} if r.get("unlocked_cap") else r
            for r in snapshot["roster"]
        ]}
    region = snapshot["region"]
    meta = formation_metadata(region)
    effects = master_data(region)[1]

    if isinstance(body.get("plan"), dict) and body["plan"].get("mode") in ("queue", "schedule"):
        from bond_queue import schedule

        def search(source, filters, simulated, budget):
            return recommend({"scenario": source, "filters": filters}, simulated, meta, parse_scenario,
                             theoretical_band, bond15_overrides, integer, InputError, effects,
                             time_budget=budget, merge_equivalent=True)["results"]

        return jsonify(schedule(body, snapshot, search, parse_scenario, progress_state, active_band,
                                lambda source, party, units: sum(party_costs(source, party, meta, units)),
                                integer, InputError))

    def candidates(scenario, filters, horizon):
        return recommend({"scenario": scenario, "filters": filters}, snapshot, meta, parse_scenario,
                         theoretical_band, bond15_overrides, integer, InputError, effects, horizon=horizon)["results"]

    return jsonify(plan(body, snapshot, candidates, parse_scenario, progress_state, active_band, integer, InputError))


_answers = OrderedDict()
_lineups = OrderedDict()
_answer_lock = Lock()


def describe_teams(teams, filters, effects):
    labels = trait_labels()
    conditions = bond_target_conditions(effects)
    for team in teams:
        if filters.get("required_weights"):
            team["weighted_score"] = team["score"]
            team["score"] = sum(g["score"] for g in team["per_run"])
        for gain in team["per_run"]:
            hits = {entry.get("ce_id") for entry in gain["effects"]}
            gain["hit_labels"] = bond_target_labels(set(gain["traits"]),
                {ce: entries for ce, entries in conditions.items() if ce in hits}, labels)
            gain["traits"] = visible_traits(gain["traits"], labels)
            gain["matched_traits"] = list(dict.fromkeys(
                labels[value] for effect in gain["effects"] for value in effect.get("matched_traits", [])
                if value in labels
            ))
        for ce in team["equips"]:
            ce["conditions"] = [
                " 或 ".join(" 且 ".join(
                    ("非 " if value < 0 else "") + labels.get(abs(value), f"特性 {abs(value)}")
                    for value in group
                ) for group in options) for options in ce["conditions"] if options
            ]


@app.post("/api/recommendations/recalculate")
def recalculate_team():
    body, snapshot = scenario_and_snapshot()
    filters = body.get("filters")
    pools = body.get("pools")
    if not isinstance(filters, dict) or not isinstance(pools, list) or len(pools) != 6:
        raise InputError("编队参数无效。")
    budget = integer(filters.get("cost"), "COST", 0, 999)
    weights = filters.get("required_weights", {})
    if not isinstance(weights, dict):
        raise InputError("权重无效。")
    source = body | {"goals": []}
    region = snapshot["region"]
    meta = formation_metadata(region)
    effects = master_data(region)[1]
    cache, cleared = {}, set(snapshot["cleared"])
    def parse(slots):
        scenario = source | {"slots": slots}
        party, _, roster, units, base, _, _, tea, _, _ = parse_scenario(
            scenario, snapshot, trait_cache=cache, cleared=cleared)
        return party, sum(party_costs(scenario, party, meta, units)), roster, units, base, tea

    slots = source.get("slots")
    party, cost, roster, units, base, tea = parse(slots)
    if cost > budget:
        raise InputError("超过原方案的 COST 上限。")
    state = progress_state(source, roster, units, roster.keys() & units.keys())
    def score_party(rows):
        gains = theoretical_band(rows, state, base, bool(tea), source.get("bond15", True))
        for g in gains:
            e = state[g["id"]]
            full = e["bond15_full"] or e["level"] == 16 or (
                e["cap"] is not None and e["level"] is not None and e["level"] >= e["cap"])
            g["score"] = 0 if full else g["theoretical"]
        return gains

    gains = score_party(party)
    by_id = {g["id"]: g for g in gains}
    total = sum(g["score"] * required_weight(weights.get(str(g["id"]), 1), InputError) for g in gains)
    result = dict(slots=slots, cost=cost, support_cost=0, score=total, per_run=gains)
    describe_equips(result, party, score_party, effects, bool(source.get("grand_battle") or source.get("multi_grand")))
    for row in party:
        if row["support"]:
            continue
        pos, sid = row["index"], row["id"]
        gain = by_id[sid]
        gain["traits"] = sorted(row["traits"])
        options = pools[pos]
        if not isinstance(options, list) or len(options)>1000:
            raise InputError("替换名单无效。")
        choices = []
        for option in options:
            if not isinstance(option, dict):
                raise InputError("替换从者无效。")
            other = integer(option.get("id"), "从者", 1, 2**31-1)
            if other in by_id or other not in state:
                continue
            form = integer(option.get("form",0), "灵基", 0, 2**31-1)
            trial = slots.copy()
            trial[pos] = slots[pos] | dict(id=other, form=form)
            try:
                rows, price, *_ = parse(trial)
            except InputError:
                continue
            if price <= budget and all(g["score"] == by_id[sid if g["id"] == other else g["id"]]["score"]
                                       for g in score_party(rows)):
                choices.append(dict(id=other, form=form, cost=price))
        gain["replacements"] = sorted(choices, key=lambda item: (item["cost"], item["id"]))
    describe_teams([result], filters, effects)
    return jsonify(result)


@app.post("/api/recommendations")
@tracked
def recommendations():
    body, snapshot = scenario_and_snapshot()
    _, effects, _ = master_data(snapshot["region"])
    key = sha256(json.dumps([updates.catalog().get("updated_at"), snapshot, body],
                            ensure_ascii=False, sort_keys=True).encode()).digest()
    filters = body.get("filters", {})
    reusable = {k:v for k,v in filters.items() if k not in ("seconds","cost","excluded_servants")} if isinstance(filters,dict) else {}
    scope = sha256(json.dumps([updates.catalog().get("updated_at"),snapshot,body | {"filters":reusable}],
                              ensure_ascii=False,sort_keys=True).encode()).digest()
    with _answer_lock:
        history = _lineups.get(scope, ())
        cached = _answers.get(key)
        if cached is not None:
            _answers.move_to_end(key)
            return app.response_class(cached, mimetype="application/json",
                                      headers={"X-Solver-Cache": "hit"})
    result = recommend(body, snapshot, formation_metadata(snapshot["region"]),
                       parse_scenario, theoretical_band, bond15_overrides, integer, InputError, effects,
                       merge_equivalent=True, history=history)
    describe_teams(result["results"], filters, effects)
    response = jsonify(result)
    if result["results"] and response.content_length <= 2000000:
        with _answer_lock:
            _lineups[scope] = tuple(team["slots"] for team in result["results"])
            _lineups.move_to_end(scope)
            if len(_lineups) > 12:
                _lineups.popitem(last=False)
            _answers[key] = response.get_data()
            if len(_answers) > 12:
                _answers.popitem(last=False)
    return response


@app.get("/api/plans")
def plans():
    with database() as db:
        rows = db.execute("SELECT id, snapshot_id, created_at, name FROM plans ORDER BY id DESC").fetchall()
    return jsonify([dict(row) for row in rows])


@app.post("/api/plans/<int:plan_id>/edit")
def edit_plan(plan_id):
    body = json_body()
    name = body.get("name")
    with database() as db:
        if body.get("action") == "delete":
            cur = db.execute("DELETE FROM plans WHERE id=?", (plan_id,))
        elif isinstance(name,str) and 0 < len(name.strip()) <= 100:
            cur = db.execute("UPDATE plans SET name=? WHERE id=?", (name.strip(), plan_id))
        else:
            raise InputError("计划名称须为 1 至 100 字。")
        if not cur.rowcount:
            abort(404)
    return jsonify(ok=True)


@app.get("/api/plans/<int:plan_id>")
def saved_plan(plan_id):
    with database() as db:
        row = db.execute("SELECT * FROM plans WHERE id = ?", (plan_id,)).fetchone()
    if row is None:
        abort(404)
    payload = json.loads(row["payload"])
    for slot in payload["scenario"]["slots"]:
        if slot:
            for key in ("ce_id", "extra_ce_id"):
                if slot.get(key):
                    slot[key] = canonical_ce(slot[key])
    snapshot = snapshot_row(row["snapshot_id"])
    overrides = payload["scenario"].get("bond15_overrides") or {}
    payload["scenario"]["bond15_overrides"] = {
        str(item["servant_id"]): overrides[str(item["servant_id"])]
        for item in snapshot["roster"] if item["level"] == 15 and str(item["servant_id"]) in overrides
    }
    scenario = payload["scenario"]
    stale = scenario.pop("frontline", True) is not True
    if scenario.get("multi_grand"):
        scenario["grand_battle"] = False
    elif any(slot and slot.get("extra_ce_id") for slot in scenario["slots"]):
        scenario["grand_battle"] = True
    if stale or payload["scenario"]["bond15_overrides"] != overrides:
        payload["result"] = simulate(payload["scenario"], snapshot)
    return jsonify(payload | {"snapshot": snapshot, "name": row["name"]})


@app.post("/api/plans")
def save_plan():
    body, snapshot = scenario_and_snapshot()
    body.pop("frontline", None)
    name = body.pop("name", None)
    if not isinstance(name, str) or not name.strip() or len(name) > 100:
        raise InputError("计划名称长度须为 1 至 100 字。")
    result = simulate(body, snapshot)
    with database() as db:
        cursor = db.execute(
            "INSERT INTO plans (snapshot_id, created_at, name, payload) VALUES (?, ?, ?, ?)",
            (snapshot["id"], datetime.now(timezone.utc).isoformat(), name.strip(),
             json.dumps({"scenario": body, "result": result}, ensure_ascii=False)),
        )
    return jsonify(id=cursor.lastrowid, result=result), 201


@app.get("/")
def home():
    if not (WEB / "index.html").exists():
        return "前端尚未构建。请在 planner-ui 目录运行 npm.cmd run build。", 503
    return send_from_directory(WEB, "index.html")


@app.get("/assets/<path:filename>")
def assets(filename):
    return send_from_directory(WEB / "assets", filename)


@app.get("/image-cache/<region>/<kind>/<filename>")
def thumbnail(region, kind, filename):
    return serve_thumbnail(app.config["THUMBNAIL_CACHE"], region, kind, filename)


@app.get("/api/launcher-health")
def launcher_health():
    return "", 200, {"X-FGO-Planner": "bond-planner"}




if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="启动本地 FGO 羁绊规划器")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--ready-file", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()

    # Load the optional native solver while the WebView starts, outside the first search budget.
    from threading import Thread

    def warm_solver():
        try:
            from ortools.sat.python import cp_model
        except ImportError:
            pass

    Thread(target=warm_projections, daemon=True).start()
    Thread(target=warm_solver, daemon=True).start()
    if args.ready_file:
        from werkzeug.serving import make_server

        with make_server("127.0.0.1", args.port, app, threaded=True) as server:
            args.ready_file.write_text(str(server.server_port), encoding="ascii")
            server.serve_forever()
    else:
        app.run(host="127.0.0.1", port=args.port, debug=False)
