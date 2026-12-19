"""Descarga en Excel de la tabla que se está viendo."""
import io

from openpyxl import Workbook
from openpyxl.styles import Font
from openpyxl.utils import get_column_letter

PCT = "0.0%"
DEC = "0.00"
P_VALUE = "0.000"


def _rows(q: dict) -> list[list]:
    """Filas de la tabla; las celdas con formato son tuplas (valor, formato)."""
    kind, by = q["kind"], q.get("comparison")
    if by and kind == "multi":
        rows = [["", *(g["label"] for g in by["groups"])]]
        for i, option in enumerate(by["options"]):
            rows.append([option, *((g["counts"][i] / g["n"] if g["n"] else None, PCT) for g in by["groups"])])
        return [*rows, ["Personas", *(g["n"] for g in by["groups"])]]
    if by and kind == "numeric":
        rows = [["", "Personas", "Media", "Desv. típica"]]
        rows += [[g["label"], g["n"], (g["mean"], DEC), (g["sd"], DEC)] for g in by["groups"]]
        if t := by["test"]:
            rows += [[], ["F de Welch", (t["statistic"], DEC)], ["gl", (t["df1"], "0.0"), (t["df2"], "0.0")],
                     ["p", (t["p_value"], P_VALUE)], ["Eta cuadrado", (t["eta2"], P_VALUE)]]
        return rows
    if by:
        header = [x for c in by["col_labels"] for x in (c, f"% {c}")]
        rows = [["", *header, "Total"]]
        for i, label in enumerate(by["row_labels"]):
            cells = [x for j, n in enumerate(by["table"][i]) for x in (n, (by["col_pct"][i][j] / 100, PCT))]
            rows.append([label, *cells, by["row_totals"][i]])
        rows.append(["Total", *(x for n in by["col_totals"] for x in (n, (1, PCT))), by["total"]])
        chi = by["chi2"]
        return rows + [[], ["Chi-cuadrado", (chi["statistic"], DEC)], ["gl", chi["dof"]],
                       ["p", (chi["p_value"], P_VALUE)], ["V de Cramér", (by["cramers_v"], P_VALUE)]]
    if kind == "multi":
        rows = [["Respuesta", "Personas", "% de personas", "% de respuestas"]]
        return rows + [[c["label"], c["count"], (c["pct_cases"] / 100, PCT), (c["pct_responses"] / 100, PCT)]
                       for c in q["categories"]]
    s = q["stats"]
    summary = [[name, (s[key], DEC)] for name, key in (
        ("Media", "mean"), ("Desv. típica", "sd"), ("Mínimo", "min"), ("P25", "p25"),
        ("Mediana", "median"), ("P75", "p75"), ("Máximo", "max")) if key in s]
    if kind == "numeric":
        return [["", "Valor"], ["Respuestas", s["n"] - s["missing"]], ["Sin responder", s["missing"]], *summary]
    rows = [["Respuesta", "Personas", "%"]]
    rows += [[f["label"], f["count"], (f["pct"] / 100, PCT)] for f in q["frequencies"]]
    rows += [[], ["Sin responder", s["missing"]]]
    return rows + summary


def to_excel(q: dict) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Tabla"

    def put(row: int, col: int, value, bold: bool = False) -> None:
        value, number_format = value if isinstance(value, tuple) else (value, None)
        cell = ws.cell(row, col)
        cell.value = value
        if isinstance(value, str):
            cell.data_type = "s"  # una respuesta que empieza por "=" no es una fórmula
        if number_format:
            cell.number_format = number_format
        if bold:
            cell.font = Font(bold=True)

    put(1, 1, q["label"], bold=True)
    if q.get("by_label"):
        put(2, 1, f"Comparado por: {q['by_label']}")
    for i, row in enumerate(_rows(q), start=4):
        for j, value in enumerate(row, start=1):
            put(i, j, value, bold=i == 4)
    ws.column_dimensions["A"].width = 42
    for j in range(2, ws.max_column + 1):
        ws.column_dimensions[get_column_letter(j)].width = 16
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()
