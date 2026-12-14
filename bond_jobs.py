"""One short-lived control record per active local HTTP solve."""
from contextvars import ContextVar
from functools import wraps
from threading import Event, Lock
from time import monotonic
from uuid import UUID

from flask import jsonify, request


class Cancelled(Exception):
    pass


class Job:
    def __init__(self):
        self.cancel = Event()
        self.started = monotonic()
        self.stage = "读取账号与限制"
        self.solver = None


_current = ContextVar("bond_job", default=None)
_jobs = {}
_lock = Lock()


def checkpoint(stage=None):
    job = _current.get()
    if job:
        if job.cancel.is_set():
            raise Cancelled
        if stage:
            job.stage = stage


def solve_model(solver, model):
    job = _current.get()
    if not job:
        return solver.solve(model)
    job.solver = solver
    try:
        checkpoint("验证最优性")
        return solver.solve(model)
    finally:
        job.solver = None
        checkpoint()


def tracked(fn):
    @wraps(fn)
    def run(*args, **kwargs):
        ident = request.args.get("job")
        if not ident:
            return fn(*args, **kwargs)
        try:
            UUID(ident)
        except ValueError:
            return jsonify(error="无效的任务编号"), 400
        job = Job()
        with _lock:
            if ident in _jobs:
                return jsonify(error="该任务已在运行"), 409
            _jobs[ident] = job
        token = _current.set(job)
        try:
            result = fn(*args, **kwargs)
            checkpoint()
            return result
        except Cancelled:
            return jsonify(error="已取消计算"), 409
        finally:
            _current.reset(token)
            with _lock:
                _jobs.pop(ident, None)
    return run


def control(ident):
    with _lock:
        job = _jobs.get(ident)
    if not job:
        return jsonify(active=False)
    if request.method == "POST":
        job.cancel.set()
        solver = job.solver
        if solver is not None:
            solver.stop_search()
    return jsonify(active=True, stage=job.stage, elapsed=round(monotonic()-job.started, 1))
