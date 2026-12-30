"""Snowfall and freezing rain derived from a model's precipitation and its precipitation type.

Each 3- or 6-hour step's new precipitation (the change in the running total) is counted as snow or as
freezing rain where the model says that type is falling at the end of the step, then summed from the
start of the run:
  snow  10:1 snowfall in inches (liquid times 10; real ratios run from about 5:1 in wet snow to 20:1+)
  ice   freezing rain in inches of liquid, an upper bound on the ice that accretes on surfaces
GFS gives categorical flags (CSNOW, CFRZR: 1 where that type falls); ECMWF a precipitation type code
(ptype: 1 rain, 3 freezing rain, 5 snow, 6 wet snow, 7 rain and snow mixed, 8 ice pellets, 12 freezing drizzle).
"""
import numpy as np

import encode

PTYPE = {"snow": {5: 1.0, 6: 1.0, 7: 0.5}, "ice": {3: 1.0, 12: 1.0}}


def weight_from_ptype(fid, codes):
    w = np.zeros(codes.shape, np.float32)
    for c, k in PTYPE[fid].items():
        w = np.where(np.round(codes) == c, k, w)
    return w


def build(fid, hours, apcp_png, apcp_field, weights, out_png, field):
    """apcp_png(fh) -> path of the running-total PNG; weights[fh] -> 0..1 array of the type at fh (missing: 0).
    Writes out_png(fh) for every hour with a running total. Returns (hours written, max)."""
    done, prev, tot, mx = [], None, None, 0.0
    for fh in sorted(hours):
        p = apcp_png(fh)
        if p is None or not p.exists():
            continue
        cur = np.nan_to_num(encode.decode_png(p, apcp_field["offset"], apcp_field["scale"]))
        if tot is None:
            tot = np.zeros(cur.shape, np.float32)
        if prev is not None and fh in weights and weights[fh].shape == cur.shape:
            tot = tot + np.maximum(cur - prev, 0) * weights[fh]
        prev = cur
        val = tot * (10.0 if fid == "snow" else 1.0)
        encode.encode_png(val, field["offset"], field["scale"], out_png(fh))
        done.append(fh); mx = max(mx, float(val.max()))
    return done, mx
