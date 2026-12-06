"""Runs inside Pyodide (in the browser). openpyxl reads the breakdown workbook.

Rules for the breakdown sheet
  * Only three columns matter: "ULD No.", "Final mile", "String". They can sit anywhere
    (other columns / blank rows / blank columns around them are fine), on any sheet.
  * ULD No.  -> a ULD id, or Bulk / Bulk-Load / Bulk Load (all become BULK).
  * Final mile containing COMAT -> label "C" (wins over String).
  * Otherwise String (1, 2, 3, 4 ...) is the label.
  * Anything that can't be read (no ULD, no usable label) is skipped, never an error.
Every public function returns a JSON string and never raises.
"""
import io
import json
import re

try:
    from openpyxl import load_workbook
except Exception:  # pragma: no cover - reported to the UI instead of crashing
    load_workbook = None

ULD_HEADERS = {"uldno", "uldnumber", "uldnum", "uldid", "uld"}
STOP_AFTER_BLANKS = 8  # consecutive fully-empty rows that end a table block


def _clean(v):
    return "" if v is None else str(v).strip()


def _alnum(v):
    return re.sub(r"[^a-z0-9]", "", _clean(v).lower())


def norm_key(s):
    """'AAD-3232W8' -> 'AAD3232W8'. Bulk / Bulk-Load / Loose -> 'BULK'. Never raises."""
    try:
        k = re.sub(r"[^A-Z0-9]", "", _clean(s).upper())
        return "BULK" if k.startswith("BULK") or k == "LOOSE" else k
    except Exception:
        return ""


def _find_headers(rows):
    """Yield (row_index, {'uld': col, 'mile': col, 'string': col}) for every header row found."""
    for i, row in enumerate(rows):
        cols = {}
        for j, cell in enumerate(row or ()):
            a = _alnum(cell)
            if not a:
                continue
            if "uld" not in cols and a in ULD_HEADERS:
                cols["uld"] = j
            elif "mile" not in cols and a.startswith("finalmile"):
                cols["mile"] = j
            elif "string" not in cols and a.startswith("string"):
                cols["string"] = j
        # need the ULD column plus at least one of the two label columns
        if "uld" in cols and ("mile" in cols or "string" in cols):
            yield i, cols


def _label(mile, string):
    """COMAT -> 'C'; else a positive whole number from String; else None (leave it)."""
    if "comat" in _alnum(mile):
        return "C"
    s = _clean(string)
    if not s:
        return None
    try:
        f = float(s)
        if f == int(f) and int(f) > 0:
            return str(int(f))
    except Exception:
        pass
    return None


def _cell(row, idx):
    try:
        return row[idx] if idx is not None and idx < len(row) else None
    except Exception:
        return None


def _open(data):
    """Open the workbook, trying normal mode first and read-only as a fallback."""
    last = None
    for ro in (False, True):
        try:
            return load_workbook(io.BytesIO(data), data_only=True, read_only=ro)
        except Exception as e:  # noqa: BLE001
            last = e
    raise last


def parse_breakdown(path):
    out = {"mapping": {}, "conflicts": [], "skipped": [], "warnings": [], "error": None}
    try:
        if load_workbook is None:
            out["error"] = "openpyxl is not available."
            return json.dumps(out)
        with open(path, "rb") as fh:
            wb = _open(fh.read())
        mapping, found_header = out["mapping"], False
        for ws in wb.worksheets:
            try:
                rows = [tuple(r) for r in ws.iter_rows(values_only=True)]
            except Exception as e:  # noqa: BLE001
                out["warnings"].append(f"Sheet '{ws.title}' could not be read: {e}")
                continue
            headers = list(_find_headers(rows))
            if not headers:
                continue
            found_header = True
            for n, (hi, cols) in enumerate(headers):
                end = headers[n + 1][0] if n + 1 < len(headers) else len(rows)
                blanks = 0
                for ri in range(hi + 1, end):
                    try:
                        row = rows[ri]
                        uld = _cell(row, cols.get("uld"))
                        mile = _cell(row, cols.get("mile"))
                        string = _cell(row, cols.get("string"))
                        if not (_clean(uld) or _clean(mile) or _clean(string)):
                            blanks += 1
                            if blanks >= STOP_AFTER_BLANKS:
                                break
                            continue
                        blanks = 0
                        key = norm_key(uld)
                        if len(key) < 5 and key != "BULK":
                            continue  # no usable ULD on this row -> leave it
                        label = _label(mile, string)
                        if label is None:
                            out["skipped"].append(_clean(uld))
                            continue
                        if key in mapping and mapping[key] != label:
                            out["conflicts"].append(key)  # first one wins
                            continue
                        mapping.setdefault(key, label)
                    except Exception as e:  # noqa: BLE001
                        out["warnings"].append(f"Row {ri + 1} on '{ws.title}' skipped: {e}")
        if not found_header:
            out["warnings"].append(
                "Couldn't find the headers 'ULD No.' and 'Final mile' / 'String' on any sheet."
            )
        elif not mapping:
            out["warnings"].append("Headers were found but no usable ULD rows were under them.")
    except Exception as e:  # noqa: BLE001
        out["error"] = f"Could not read the Excel file: {e}"
    return json.dumps(out)


def assign(ulds_json, mapping_json):
    """Match ULDs read from the load sheet to breakdown labels. Unknown -> None (left alone)."""
    try:
        ulds, mapping = json.loads(ulds_json), json.loads(mapping_json)
        return json.dumps({u: mapping.get(norm_key(u)) for u in ulds})
    except Exception:
        return "{}"


def reconcile(sheet_ulds_json, mapping_json):
    """ULDs in the breakdown that never appear on the load sheet."""
    try:
        sheet = {norm_key(u) for u in json.loads(sheet_ulds_json)}
        return json.dumps(sorted(k for k in json.loads(mapping_json) if k not in sheet))
    except Exception:
        return "[]"
