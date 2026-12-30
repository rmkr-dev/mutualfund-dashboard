"""Builds synthetic Zerodha-Console-style exports for tests (no real portfolio data).

Run:  python test/fixtures/make_fixtures.py
Writes holdings_2026-11-15.xlsx, holdings_2026-12-22.xlsx and tradebook_MF_2023-2026.csv
next to this script. NAVs are real AMFI NAVs on those dates so the numbers line up.
"""
import csv
import os
import zipfile
from xml.sax.saxutils import escape

HERE = os.path.dirname(os.path.abspath(__file__))

FUNDS = {
    "PPFAS": ("Parag Parikh Flexi Cap Fund - Direct Plan - Growth", "INF879O01027"),
    "NIPSC": ("Nippon India Small Cap Fund - Direct Plan - Growth Plan", "INF204K01K15"),
    "UTIN50": ("UTI Nifty 50 Index Fund - Direct Plan - Growth Option", "INF789F01XA0"),
    "ICIHYB": ("ICICI Prudential Equity & Debt Fund - Direct Plan - Growth", "INF109K01Y07"),
}

# (fund, date, side, amount_or_units, nav). Buys give rupees, sells give units.
TRADES = [
    ("PPFAS", "2023-01-10", "buy", 50000, 50.9772),
    ("UTIN50", "2023-01-10", "buy", 30000, 121.6982),
    ("NIPSC", "2023-07-10", "buy", 40000, 121.5571),
    ("PPFAS", "2024-03-11", "buy", 30000, 74.6367),
    ("ICIHYB", "2024-03-11", "buy", 20000, 368.27),
    ("NIPSC", "2025-06-10", "buy", 25000, 191.3794),
    ("UTIN50", "2025-06-10", "sell", 50, 174.3516),
    ("PPFAS", "2026-02-10", "buy", 20000, 94.1421),
    ("UTIN50", "2026-11-10", "buy", 35000, 176.4383),
    ("ICIHYB", "2026-12-01", "sell", None, 469.35),  # sell everything
]


def lots_until(as_of):
    """FIFO lots per fund for trades on or before as_of."""
    lots = {k: [] for k in FUNDS}
    for f, d, side, x, nav in TRADES:
        if d > as_of:
            continue
        if side == "buy":
            lots[f].append([d, round(x / nav, 3), nav])
        else:
            units = x if x is not None else sum(l[1] for l in lots[f])
            while units > 1e-6 and lots[f]:
                take = min(units, lots[f][0][1])
                lots[f][0][1] -= take
                units -= take
                if lots[f][0][1] <= 1e-6:
                    lots[f].pop(0)
    return lots


def col(i):
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def sheet_xml(rows):
    out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>']
    for ri, row in enumerate(rows):
        out.append(f'<row r="{ri + 1}">')
        for ci, v in enumerate(row):
            ref = f"{col(ci)}{ri + 1}"
            if v is None or v == "":
                continue
            if isinstance(v, (int, float)):
                out.append(f'<c r="{ref}"><v>{v}</v></c>')
            else:
                out.append(f'<c r="{ref}" t="inlineStr"><is><t>{escape(str(v))}</t></is></c>')
        out.append("</row>")
    out.append("</sheetData></worksheet>")
    return "".join(out)


def write_xlsx(path, sheets):
    names = list(sheets)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' + "".join(f'<Override PartName="/xl/worksheets/sheet{i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(len(names))) + "</Types>")
        z.writestr("_rels/.rels", '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        z.writestr("xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + "".join(f'<sheet name="{escape(n)}" sheetId="{i + 1}" r:id="rId{i + 1}"/>' for i, n in enumerate(names)) + "</sheets></workbook>")
        z.writestr("xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + "".join(f'<Relationship Id="rId{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i + 1}.xml"/>' for i in range(len(names))) + "</Relationships>")
        for i, n in enumerate(names):
            z.writestr(f"xl/worksheets/sheet{i + 1}.xml", sheet_xml(sheets[n]))


def holdings_file(as_of, closing):
    lots = lots_until(as_of)
    header = ["Symbol", "ISIN", "Quantity Available", "Quantity Discrepant", "Quantity Long Term", "Quantity Pledged (Margin)", "Quantity Pledged (Loan)", "Average Price", "Previous Closing Price", "Unrealized P&L", "Unrealized P&L Pct."]
    rows = [[], ["", "Client ID", "TEST01"], [], ["", f"Mutual Funds Holdings Statement as on {as_of}"], [], [""] + header]
    y, m, d = map(int, as_of.split("-"))
    for f, ls in lots.items():
        units = round(sum(l[1] for l in ls), 3)
        if units <= 0:
            continue
        cost = sum(l[1] * l[2] for l in ls)
        lt = round(sum(l[1] for l in ls if (y - int(l[0][:4])) * 12 + (m - int(l[0][5:7])) > 12), 3)
        avg = round(cost / units, 4)
        pnl = round(units * closing[f] - cost, 2)
        rows.append(["", FUNDS[f][0], FUNDS[f][1], units, 0, lt, 0, 0, avg, closing[f], pnl, round(pnl / cost * 100, 2)])
    equity = [[], ["", "Client ID", "TEST01"], [], ["", f"Equity Holdings Statement as on {as_of}"], [], [""] + header, ["", "INFY", "INE009A01021", 5, 0, 5, 0, 0, 1400.5, 1810.2, 2048.5, 29.25]]
    path = os.path.join(HERE, f"holdings_{as_of}.xlsx")
    write_xlsx(path, {"Equity": equity, "Mutual Funds": rows})
    return path


def tradebook():
    path = os.path.join(HERE, "tradebook_MF_2023-2026.csv")
    lots = {k: 0.0 for k in FUNDS}
    with open(path, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["symbol", "isin", "trade_date", "exchange", "segment", "series", "trade_type", "auction", "quantity", "price", "trade_id", "order_id", "order_execution_time"])
        for i, (f, d, side, x, nav) in enumerate(TRADES):
            units = round(x / nav, 3) if side == "buy" else (x if x is not None else round(lots[f], 3))
            lots[f] += units if side == "buy" else -units
            w.writerow([FUNDS[f][0], FUNDS[f][1], d, "BSE", "MF", "", side, "false", units, nav, f"T{1000 + i}", f"O{5000 + i}", f"{d}T10:00:00"])
    return path


if __name__ == "__main__":
    print(holdings_file("2026-11-15", {"PPFAS": 93.9884, "NIPSC": 200.9499, "UTIN50": 176.4383, "ICIHYB": 459.04}))
    print(holdings_file("2026-12-22", {"PPFAS": 96.2368, "NIPSC": 204.3515, "UTIN50": 179.384, "ICIHYB": 463.23}))
    print(tradebook())
