"""Avisos sobre los datos: qué conviene mirar antes de analizar.

Ningún aviso cambia nada por sí solo; cada uno propone una acción que la
persona puede aceptar, aplicar solo a algunas preguntas o descartar.
"""
import re

import pandas as pd

from .stats import as_text, classify_role

NONRESPONSE_CODES = {-99, -98, -97, -9, -8, -1, 77, 88, 97, 98, 99, 777, 888, 997, 998, 999, 7777, 8888, 9998, 9999}
MIN_COLUMNS_FOR_DUPLICATES = 10

_NONRESPONSE_TEXT = re.compile(
    r"^(n\.?\s?s\.?|n\.?\s?c\.?)(\s*[/\-y]?\s*n\.?\s?c\.?)?$"
    r"|^(no sab|no (lo )?s[eé]\b|no contest|no respond|ns\s*/\s*nc|prefiero no|sin respuesta|sin contestar"
    r"|don.?t know|prefer not|no answer|refused)",
    re.IGNORECASE,
)


def _number(text: str) -> float | None:
    try:
        return float(text)
    except ValueError:
        return None


def nonresponse_values(series: pd.Series) -> list[str]:
    """Valores que parecen significar «no sabe» o «no contesta»."""
    texts = [str(t) for t in as_text(series.dropna()).unique()]
    if len(texts) < 2:
        return []
    found = [t for t in texts if _NONRESPONSE_TEXT.search(re.sub(r"^\d+[\s.)\-]+", "", t.strip()))]

    numbers = {t: n for t in texts if (n := _number(t)) is not None}
    candidates = {t: n for t, n in numbers.items() if n in NONRESPONSE_CODES}
    rest = [n for t, n in numbers.items() if t not in candidates]
    if candidates and (rest or len(numbers) < len(texts)):
        low, high = (min(rest), max(rest)) if rest else (0, 0)
        # Solo si el código queda muy lejos del resto: 99 es raro en una
        # escala de 1 a 5, pero no en una variable de edad.
        limit = max(high * 1.5, high + (high - low) * 0.5)
        found += [t for t, n in candidates.items() if n > limit or (n < 0 <= low)]
    return found


def _duplicates(df: pd.DataFrame, roles: dict[str, str]) -> pd.Series:
    columns = [c for c in df.columns if roles[c] != "open" and df[c].nunique() < len(df)]
    columns = [c for c in columns if df[c].nunique() > 1]
    if len(columns) < MIN_COLUMNS_FOR_DUPLICATES:
        return pd.Series(False, index=df.index)
    sub = df[columns]
    return sub.duplicated() & sub.notna().any(axis=1)


def duplicate_rows(df: pd.DataFrame) -> pd.Series:
    return _duplicates(df, {c: classify_role(df[c]) for c in df.columns})


def build_notices(session: dict, variables: list[dict]) -> list[dict]:
    df, labels = session["df"], session["labels"]
    hidden, dismissed = session["hidden"], session["dismissed"]
    in_sets = {v for m in session["mrsets"].values() for v in m["variables"]}
    items: dict[str, list[dict]] = {"nonresponse": [], "empty": [], "constant": []}

    for v in variables:
        name = v["name"]
        if name in hidden:
            continue
        item = {"var": name, "label": labels.get(name, name)}
        if v["n_unique"] == 0:
            items["empty"].append(item)
            continue
        if v["n_unique"] == 1 and name not in in_sets:
            # Un solo valor con huecos suele ser una casilla de respuesta múltiple.
            if v["n_missing"] == 0:
                items["constant"].append({**item, "values": [str(as_text(df[name].dropna()).iloc[0])]})
            continue
        if v["role"] == "open":
            continue
        values = nonresponse_values(df[name])
        if values:
            n = int(as_text(df[name]).isin(values).sum())
            items["nonresponse"].append({**item, "values": values, "n": n})

    notices = []
    for kind, found in items.items():
        pending = [i for i in found if f"{kind}:{i['var']}" not in dismissed]
        if pending:
            notices.append({"kind": kind, "items": pending})

    if "duplicates" not in dismissed:
        n = int(_duplicates(df, {v["name"]: v["role"] for v in variables}).sum())
        if n:
            notices.insert(min(1, len(notices)), {"kind": "duplicates", "n": n, "items": []})
    return notices
