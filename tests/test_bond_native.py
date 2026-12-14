"""Compare the optional native relaxation against exhaustive legal choices."""
from itertools import combinations
from random import Random
import unittest
from unittest.mock import patch
import bond_native as native


class NativeTests(unittest.TestCase):
    def test_fallback(self):
        with patch.dict("os.environ", FGO_PURE_PYTHON="1"):
            self.assertIsNone(native.compile_bound({}, {}, [], None, set(), set(), 1200, 1000, 3, 5))

    @unittest.skipUnless(native._bound, "local accelerator unavailable")
    def test_bound(self):
        rng = Random(729)
        for _ in range(40):
            ids = range(7)
            keys = [(1, False), (2, True)]
            matrix = {i:[(f, 12, {k:(rng.randrange(500), rng.randrange(50)) for k in keys})
                         for f in range(2)] for i in ids}
            context = {i:(i != 4, (), rng.randrange(200), 20) for i in ids}
            with patch.dict("os.environ", FGO_PURE_PYTHON=""):
                upper = native.compile_bound(matrix, context, keys, lambda sid:1, {0}, {1,2,3},
                                             6740, 5653, 2, 5)
            def value(i, raw):
                if not context[i][0]:
                    return 0
                return max(raw*(1250+context[i][2]+sum(x for x,y in p.values()))//1000+
                           20+sum(y for x,y in p.values()) for _,_,p in matrix[i])
            gains = {(i,front):value(i,6740 if front else 5653) for i in ids for front in (True,False)}
            for n in (0,2,3):
                best = max(sum(gains[i,i in front] for i in team)
                           for team in combinations(ids,5) if 0 in team and len(set(team)&{1,2,3})>=n
                           for front in combinations(team,2))
                self.assertGreaterEqual(upper(keys,250,n),best)
