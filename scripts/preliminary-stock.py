"""Local sandbox ledger only. Read a public BOLT catalog snapshot on stdin.
No staff permissions, store allocation, inventory mutations or publication API.
"""
import csv
import json
from pathlib import Path
import sqlite3
import sys


def project(products):
    by_id = {}
    for p in products:
        if p.get("status") != "ACTIVE":
            continue
        for v in p.get("presentaciones", []):
            if not v.get("commercialListing"):
                continue
            key = v["varianteId"]
            if not key or key in by_id:
                raise ValueError("Referencia vacía o duplicada")
            price = v.get("price")
            priced = type(price) is int and price > 0
            measured = v.get("transport") or {}
            grams = measured.get("weightGrams")
            packing = measured.get("packagingGrams")
            review = not (type(grams) is int and grams > 0 and type(packing) is int
                          and packing >= 0 and grams + packing <= 50000 and measured.get("dimensionsCm"))
            by_id[key] = (key, p["id"], p["name"], v["nombre"], price if priced else None,
                          20 if priced else 0, "REVISAR" if review else "CON FICHA",
                          "PRELIMINAR", 0)
    if not by_id:
        raise ValueError("Catálogo sin referencias comerciales")
    return list(by_id.values())


def safe_cell(value):
    return "'" + value if isinstance(value,str) and value.lstrip().startswith(("=", "+", "-", "@")) else value


def main():
    rows = project(json.load(sys.stdin))
    directory = Path(sys.argv[1])
    directory.mkdir(parents=True, exist_ok=True)
    # An unassigned pool per variant. Replaying the same input replaces the snapshot.
    with sqlite3.connect(directory / "preliminar.sqlite") as db:
        db.execute("""CREATE TABLE IF NOT EXISTS preliminar(
            variante TEXT PRIMARY KEY, producto TEXT, nombre TEXT, presentacion TEXT,
            precio_cop INTEGER, unidades INTEGER CHECK(unidades IN (0,20)), logistica TEXT,
            estado TEXT CHECK(estado='PRELIMINAR'), publicables INTEGER CHECK(publicables=0))""")
        db.execute("DELETE FROM preliminar")
        db.executemany("INSERT INTO preliminar VALUES(?,?,?,?,?,?,?,?,?)", rows)
        print(db.execute("""SELECT count(*), count(precio_cop), sum(unidades), sum(publicables),
          sum(logistica='CON FICHA' AND unidades=20) FROM preliminar""").fetchone())
        with (directory / "inventario-preliminar.csv").open("w", encoding="utf-8-sig", newline="") as f:
            out = csv.writer(f, delimiter=";")
            query = db.execute("SELECT * FROM preliminar ORDER BY variante")
            out.writerow([col[0] for col in query.description])
            out.writerows([safe_cell(cell) for cell in row] for row in query)


if __name__ == "__main__":
    main()
