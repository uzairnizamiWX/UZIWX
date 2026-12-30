#!/usr/bin/env bash
# Builds small Excel, zipped shapefile and CSV files, then runs the lab's exposure reader on them in Node.
set -euo pipefail
cd "$(dirname "$0")/../.."
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
python3 - "$T" <<'PY'
import os, sys, zipfile, openpyxl, shapefile
import pyarrow as pa, pyarrow.parquet as pq
os.chdir(sys.argv[1])
wb = openpyxl.Workbook(); ws = wb.active; ws.title = "Locations"
ws.append(["Location ID", "Location Name", "Account Name", "Latitude", "Longitude", "Construction", "Occupancy", "Year Built", "Number of Stories", "Building Value", "Contents Value", "BI Value"])
ws.append(["L1", "Dallas Store", "Acme & Sons", 32.78, -96.80, "Joisted masonry", "Retail", 1985, 1, 1000000, 500000, 200000])
ws.append(["L2", "Houston Tower", "Acme & Sons", 29.76, -95.37, "Fire resistive", "Office", 2005, 12, "$25,000,000", 8000000, 3000000])
ws.append(["L3", "Nowhere", "<Beta>", 0, 0, "x", "y", 2000, 1, 1, 1, 1])
wb.create_sheet("Notes").append(["ignore me"]); wb.save("t.xlsx")
w = shapefile.Writer("pts", shapeType=shapefile.POINT); w.field("LOCNUM", "C"); w.field("TIV", "N", decimal=0); w.field("OCC", "C")
w.point(-80.19, 25.76); w.record("S1", 5000000, "Hotel"); w.point(-81.66, 30.33); w.record("S2", 750000, "Retail"); w.close()
open("pts.prj", "w").write('GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]]')
with zipfile.ZipFile("pts.zip", "w", zipfile.ZIP_DEFLATED) as z:
    for e in ["shp", "shx", "dbf", "prj"]: z.write("pts." + e)
open("t.csv", "w").write('\ufeffLocNumber;Latitude;Longitude;OccupancyCode;BuildingTIV;ContentsTIV\n"A;1";40.71;-74.0;"Office, ""tower""";"2,000,000";1000000\r\nA2;41.88;-87.63;Warehouse;3000000;\r\nbad;;;x;1;1\n')
n = 200000
lat = [34.69 + (i % 100) * 1e-3 for i in range(n)]; lat[1] = None   # one row without coordinates
pq.write_table(pa.table({"LocNumber": [f"P{i}" for i in range(n)], "LocName": [f"Plant {i} Osaka" for i in range(n)], "Latitude": lat, "Longitude": [135.5 + (i % 50) * 1e-3 for i in range(n)],
  "CountryCode": pa.array(["JP"] * n).dictionary_encode(), "OccupancyCode": pa.array(["Light manufacturing"] * n).dictionary_encode(), "YearBuilt": pa.array([1950 + i % 70 for i in range(n)], pa.int64()),
  "BuildingTIV": pa.array([1_000_000 + i for i in range(n)], pa.int64())}), "t.parquet", compression="zstd", row_group_size=50000)
PY
node scripts/test_exposure.mjs "$T"
