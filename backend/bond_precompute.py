"""Versioned static bond projections. Contains no user or account state."""
import hashlib
import json
import logging
import os
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path
from threading import RLock

from bond_calculator import form_traits, matches
from planner_catalog import planning_effects, support_ce_allowed, playable

PATH = Path(__file__).resolve().parents[1] / "bond-precompute.sqlite3"
VERSION = 1
TABLES = ("active_traits", "ce_rules", "trait_profiles", "bond_vectors",
          "form_mapping", "conditional_traits")
_lock = RLock()
_memory = {}


def digest(data):
    return hashlib.sha256(json.dumps(data, separators=(",", ":"), default=sorted).encode()).hexdigest()


def rules_for(effects):
    effects = planning_effects(effects)
    rules = []
    for ce, mlb, aid in sorted(effects):
        if not mlb or (aid and not support_ce_allowed(ce, effects)):
            continue
        entries = []
        for e, groups, partial in effects[ce, mlb, aid]:
            if e["scope"] != "party" or e["wearer_traits"] or e["wearer_trait"]:
                continue  # Entire search falls back if this card is in use.
            entries.append(([sorted(g) for g in groups], sorted(partial),
                            round(e["percent"] * 10), e["flat_points"]))
        if len(entries) == len(effects[ce, mlb, aid]):
            rules.append((ce, aid, entries))
    return rules


def build(units, meta, rules):
    active = sorted({abs(x) for _, _, row in rules for groups, partial, _, _ in row
                     for group in [*groups, partial] for x in group})
    bits = {x: 1 << i for i, x in enumerate(active)}

    def pair(group):
        return (sum(bits[x] for x in set(group) if x > 0),
                sum(bits[-x] for x in set(group) if x <= 0))

    compiled = [[([pair(g) for g in groups], *pair(partial), rate, flat)
                 for groups, partial, rate, flat in row] for _, _, row in rules]
    profiles, vectors, forms, conditional = {}, {}, [], []
    for sid, unit in units.items():
        costs = meta[str(sid)]
        for form in sorted(set(range(5)) | set(map(int, unit["costumes"]))):
            traits = form_traits(unit, form, set())
            mask = sum(bits[x] for x in traits if x in bits)
            if mask not in profiles:
                vector = []
                for row, (_, _, source) in zip(compiled, rules):
                    rate = flat = 0
                    for (groups, pos, neg, r, f), (gs, p, _, _) in zip(row, source):
                        hit = (any(mask & a == a and (not b or mask & b != b) for a, b in groups)
                               if groups else (not pos or bool(mask & pos)) and not mask & neg)
                        reference = (any(matches(traits, g, require_all=True) for g in gs)
                                     if gs else matches(traits, p, require_all=False))
                        if hit != reference:
                            raise ValueError("Inconsistent bond trait mask")
                        if hit:
                            rate += r
                            flat += f
                    vector.append((rate, flat))
                profiles[mask] = vectors.setdefault(tuple(vector), len(vectors))
            costume = unit["costumes"].get(str(form), {}).get("id", form)
            price = costs["forms"].get(str(costume), costs["forms"].get(str(form), costs["cost"]))
            forms.append((sid, form, price, str(mask)))
        for add in unit.get("traitAdd", []):
            if not add["eventId"] and add["condType"] == "questClear":
                conditional.append((sid, add["condId"], add["limitCount"], add["trait"]))
    return dict(active_traits=active, ce_rules=rules,
                trait_profiles=[(str(mask), vid) for mask, vid in profiles.items()],
                bond_vectors=list(vectors), form_mapping=forms, conditional_traits=conditional)


class Index:
    def __init__(self, data):
        self.keys = [(ce, aid) for ce, aid, _ in data["ce_rules"]]
        self.vectors = [{k: tuple(v) for k, v in zip(self.keys, row) if any(v)}
                        for row in data["bond_vectors"]]
        profiles = dict(data["trait_profiles"])
        self.forms = {(sid, form): profiles[mask] for sid, form, _, mask in data["form_mapping"]}
        self.quests = {}
        for sid, quest, _, _ in data["conditional_traits"]:
            self.quests.setdefault(quest, set()).add(sid)

    def project(self, relevant, cleared):
        if not relevant.issubset(self.keys):
            return None
        skip = set().union(*(ids for q, ids in self.quests.items() if q in cleared))
        vectors = [{k: v for k, v in row.items() if k in relevant} for row in self.vectors]
        return {key: vectors[vid] for key, vid in self.forms.items() if key[0] not in skip}


def read(db, region, signature):
    row = db.execute("SELECT signature,checksum FROM precompute_meta WHERE region=?", (region,)).fetchone()
    if not row or row[0] != signature:
        return None
    data = {t: [json.loads(v) for v, in db.execute(
        f"SELECT payload FROM {t} WHERE region=? ORDER BY ordinal", (region,))] for t in TABLES}
    if digest(data) != row[1]:
        return None
    return Index(data)


def publish(path, region, signature, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name, delete=False) as temp:
        tmp = Path(temp.name)
    try:
        with closing(sqlite3.connect(tmp)) as db:
            if path.exists():
                try:
                    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as old:
                        if old.execute("PRAGMA quick_check").fetchone() == ("ok",) and old.execute(
                                "PRAGMA user_version").fetchone()[0] == VERSION:
                            old.backup(db)
                except sqlite3.DatabaseError:
                    logging.warning("Rebuilding unreadable bond cache")
            db.execute(f"PRAGMA user_version={VERSION}")
            db.execute("CREATE TABLE IF NOT EXISTS precompute_meta(region TEXT PRIMARY KEY, signature TEXT, checksum TEXT)")
            for table in TABLES:
                db.execute(f"CREATE TABLE IF NOT EXISTS {table}(region TEXT, ordinal INTEGER, payload TEXT, PRIMARY KEY(region,ordinal))")
                db.execute(f"DELETE FROM {table} WHERE region=?", (region,))
                db.executemany(f"INSERT INTO {table} VALUES(?,?,?)",
                               ((region, i, json.dumps(v)) for i, v in enumerate(data[table])))
            db.execute("INSERT OR REPLACE INTO precompute_meta VALUES(?,?,?)", (region, signature, digest(data)))
            db.commit()
            index = read(db, region, signature)
            if index is None or db.execute("PRAGMA quick_check").fetchone() != ("ok",):
                raise ValueError("Invalid precompute database")
        os.replace(tmp, path)
        return index
    finally:
        tmp.unlink(missing_ok=True)


def get(region, servants, effects, metadata, dictionary):
    with _lock:
        key = (PATH, region)
        previous = _memory.get(key)
        if previous and previous[0] is servants and previous[1] is effects and previous[2] is metadata:
            return previous[3]
        try:
            units = {sid: unit for sid, unit in servants.items() if playable(sid, servants, dictionary)}
            rules = rules_for(effects)
            meta = metadata["servant"]
            signature = digest([VERSION, rules, [(sid, u.get("traits"), u.get("ascensionAdd"),
                                u.get("costumes"), u.get("traitAdd"), meta[str(sid)]) for sid, u in units.items()]])
            index = None
            if PATH.exists():
                try:
                    with closing(sqlite3.connect(PATH.as_uri() + "?mode=ro", uri=True)) as db:
                        index = read(db, region, signature)
                except (sqlite3.DatabaseError, ValueError, TypeError, KeyError, IndexError):
                    logging.warning("Invalid bond cache, rebuilding %s", region)
            if index is None:
                index = publish(PATH, region, signature, build(units, meta, rules))
            _memory[key] = servants, effects, metadata, index
            return index
        except Exception:
            logging.exception("Bond cache unavailable, using original evaluator")
            return None
