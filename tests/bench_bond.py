"""Reproducible desktop benchmark with a temporary full-roster demo."""
from time import perf_counter
from tempfile import TemporaryDirectory
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
import bond_planner as b


def run(snapshot, filters, **scenario):
    region = snapshot["region"]
    body = {"filters": filters, "scenario": {"slots": [None]*6, "quest": {"base": 1000}, **scenario}}
    return b.recommend(body, snapshot, b.formation_metadata(region), b.parse_scenario, b.theoretical_band,
                       b.bond15_overrides, b.integer, b.InputError, b.master_data(region)[1],
                       own_count=filters.get("count", 5), ce_limit=filters.get("equip_count"))


if __name__ == "__main__":
    with TemporaryDirectory() as tmp:
        b.app.config["DATABASE"] = Path(tmp) / "bench.sqlite3"
        snapshot = b.user_state()["snapshot"]
        for settings in ({"seconds": 1}, {}, {"grand_battle": True}, {"fixed_costs": {"1": 12}}):
            start = perf_counter()
            result = run(snapshot, {"position_only": True, **settings}, quest={"base": 855})
            print(settings, round(perf_counter()-start, 3), result["proof"], result["timing"],
                  [r["score"] for r in result["results"]], flush=True)
