"""Optional x64 accelerator. Python owns all buffers for the duration of the call."""
import ctypes as c
import os
from pathlib import Path

try:
    _bound = c.CDLL(str(Path(__file__).with_suffix(".dll"))).outfit_bound_v1
    _bound.restype = c.c_int64
    _bound.argtypes = [c.POINTER(c.c_int64), c.c_int, c.c_int, c.POINTER(c.c_int)] + [c.c_int]*7
except (OSError, AttributeError):
    _bound = None


def compile_bound(forms, context, keys, size, mandatory, crowns, front, back, seats, capacity):
    if (_bound is None or os.environ.get("FGO_PURE_PYTHON") or not 1 <= capacity <= 5
            or not 0 <= seats <= 3 or not forms):
        return None
    offsets = {k: 6+2*i for i,k in enumerate(keys)}
    stride = 6 + 2*len(offsets)
    values = []
    for sid, options in forms.items():
        earns, _, rate, flat = context[sid]
        values.extend((1 if sid in mandatory else min(capacity,size(sid)), int(sid in crowns),
                       int(sid in mandatory), rate, flat, int(earns)))
        for key in offsets:
            # Independent maxima relax the requirement to use one form.
            pairs = [p.get(key,(0,0)) for _, _, p in options]
            values.extend(map(max,zip(*pairs)))
    if len(values) != stride*len(forms) or any(not 0 <= v <= 100000000 for v in values):
        return None
    table = (c.c_int64 * len(values))(*values)
    cards = (c.c_int * 16)()

    def evaluate(keys, provider, minimum):
        if len(keys) > len(cards):
            return float("inf")
        for i,key in enumerate(keys):
            cards[i] = offsets[key]
        return _bound(table,len(forms),stride,cards,len(keys),front,back,seats,capacity,provider,minimum)
    return evaluate
