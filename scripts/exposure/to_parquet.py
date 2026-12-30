#!/usr/bin/env python3
"""Convert a location file (CSV/TSV or Excel .xlsx) to Parquet for the Atmorisk lab's exposure overlay.
Parquet is read in pieces in the browser, so millions of locations load in seconds. Columns are kept as
they are; the lab matches OED-style names (LocNumber, LocName, Latitude, Longitude, BuildingTIV ...).

  pip install pyarrow openpyxl
  python scripts/exposure/to_parquet.py portfolio.csv            -> portfolio.parquet
  python scripts/exposure/to_parquet.py portfolio.xlsx --sheet Locations --out p.parquet
"""
import argparse
import pathlib
import sys

import pyarrow as pa
import pyarrow.csv as pacsv
import pyarrow.parquet as pq

NUMERIC = {"latitude", "longitude", "buildingtiv", "contentstiv", "bitiv", "tiv", "numberofstoreys", "yearbuilt"}


def from_xlsx(path, sheet):
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    ws = wb[sheet] if sheet else wb.worksheets[0]
    rows = ws.iter_rows(values_only=True)
    head = [str(h).strip() if h is not None else f"col{i + 1}" for i, h in enumerate(next(rows))]
    cols = [[] for _ in head]
    for r in rows:
        for i in range(len(head)):
            cols[i].append(r[i] if i < len(r) else None)
    out = {}
    for h, c in zip(head, cols):
        if h.lower().replace(" ", "") in NUMERIC:
            out[h] = pa.array([float(str(v).replace(",", "").replace("$", "")) if v not in (None, "") else None for v in c], pa.float64())
        else:
            out[h] = pa.array([None if v is None else str(v) for v in c], pa.string())
    return pa.table(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src")
    ap.add_argument("--out")
    ap.add_argument("--sheet", help="Excel sheet name (default: the first)")
    a = ap.parse_args()
    src = pathlib.Path(a.src)
    out = pathlib.Path(a.out) if a.out else src.with_suffix(".parquet")
    if src.suffix.lower() == ".xlsx":
        t = from_xlsx(src, a.sheet)
    elif src.suffix.lower() in (".csv", ".tsv", ".txt"):
        first = src.open(encoding="utf-8-sig", errors="replace").readline()
        delim = max([",", "\t", ";", "|"], key=first.count)   # the separator the header line uses most
        t = pacsv.read_csv(src, parse_options=pacsv.ParseOptions(delimiter=delim), read_options=pacsv.ReadOptions(block_size=1 << 26))
    else:
        sys.exit("expected .csv, .tsv or .xlsx")
    # Text columns with few distinct values (construction, occupancy, country) shrink a lot as dictionaries.
    pq.write_table(t, out, compression="zstd", row_group_size=250_000, use_dictionary=True)
    print(f"done: {t.num_rows:,} rows, {t.num_columns} columns -> {out} ({out.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
