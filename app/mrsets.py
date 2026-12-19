"""Conjuntos de respuesta múltiple al estilo SPSS ($mrsets).

Dos tipos:
- "dichotomy": cada variable del conjunto representa una opción, con un valor
  que indica que fue seleccionada (p. ej. media_tv = "1" si se marcó TV).
- "category": varias variables comparten el mismo dominio de categorías
  (p. ej. primera_opcion, segunda_opcion, tercera_opcion) y se cuentan todas
  las respuestas juntas.

El resumen replica la tabla de frecuencias de respuesta múltiple de SPSS:
N y % de respuestas, y % de casos (sobre encuestados con alguna respuesta).
"""
import re

import pandas as pd

from . import stats as statsmod


def _normalize_value(value: str) -> str:
    """Iguala el valor escrito por el usuario al texto de los datos ("1.0" -> "1")."""
    text = str(value).strip()
    return re.sub(r"^(-?\d+)[.,]0+$", r"\1", text)


def build_dichotomy_summary(
    df: pd.DataFrame, variables: list[str], variable_labels: dict[str, str], dichotomy_value: str
) -> dict:
    dv = _normalize_value(dichotomy_value)
    texts = {v: statsmod.as_text(df[v]) for v in variables}
    selected = pd.DataFrame({v: t == dv for v, t in texts.items()})
    counts = selected.sum(axis=0)
    n_responses = int(counts.sum())
    n_cases = int(selected.any(axis=1).sum())

    categories = []
    for v in variables:
        count = int(counts[v])
        categories.append(
            {
                "variable": v,
                "label": variable_labels.get(v, v),
                "count": count,
                "pct_responses": (count / n_responses * 100) if n_responses else 0.0,
                "pct_cases": (count / n_cases * 100) if n_cases else 0.0,
            }
        )
    categories.sort(key=lambda c: -c["count"])

    warning = None
    if n_responses == 0:
        found = list(dict.fromkeys(x for t in texts.values() for x in t.dropna().unique()))
        shown = ", ".join(f'"{x}"' for x in found[:8]) + (", …" if len(found) > 8 else "")
        warning = f'Ningún caso tiene el valor "{dv}" en estas variables.'
        if found:
            warning += f" Valores encontrados: {shown}. Vuelve a crear el conjunto con el que indique «seleccionado»."

    return {
        "type": "dichotomy",
        "n_responses": n_responses,
        "n_cases": n_cases,
        "categories": categories,
        "warning": warning,
    }


def build_category_summary(df: pd.DataFrame, variables: list[str]) -> dict:
    parts = [statsmod.as_text(df[v].dropna()) for v in variables]
    stacked = pd.concat(parts, axis=0) if parts else pd.Series(dtype=object)
    vc = stacked.value_counts()

    n_responses = int(vc.sum())
    n_cases = int(df[variables].notna().any(axis=1).sum())

    ref_series = df[variables[0]] if variables else pd.Series(dtype=object)
    ordered_labels = statsmod.category_order(ref_series, list(vc.index))

    categories = [
        {
            "variable": None,
            "label": label,
            "count": int(vc[label]),
            "pct_responses": (float(vc[label]) / n_responses * 100) if n_responses else 0.0,
            "pct_cases": (float(vc[label]) / n_cases * 100) if n_cases else 0.0,
        }
        for label in ordered_labels
    ]

    return {"type": "category", "n_responses": n_responses, "n_cases": n_cases, "categories": categories}


def build_summary(df: pd.DataFrame, mrset: dict, labels: dict[str, str]) -> dict:
    if mrset["type"] == "dichotomy":
        return build_dichotomy_summary(df, mrset["variables"], labels, mrset["dichotomy_value"])
    return build_category_summary(df, mrset["variables"])


def compare_summary(df: pd.DataFrame, mrset: dict, labels: dict[str, str], by: str) -> dict:
    """Porcentaje de casos que elige cada opción, por separado en cada grupo."""
    groups_text = statsmod.as_text(df[by])
    total = build_summary(df[groups_text.notna()], mrset, labels)
    key = "variable" if mrset["type"] == "dichotomy" else "label"
    groups = []
    for g in statsmod.category_order(df[by], groups_text.dropna().unique().tolist()):
        part = build_summary(df[groups_text == g], mrset, labels)
        counts = {c[key]: c["count"] for c in part["categories"]}
        groups.append({"label": g, "n": part["n_cases"], "counts": [counts.get(c[key], 0) for c in total["categories"]]})
    return {
        "options": [c["label"] for c in total["categories"]],
        "groups": groups,
        "n_cases": total["n_cases"],
        "warning": total.get("warning"),
    }
