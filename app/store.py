"""Almacén en memoria de los datasets subidos, indexados por sesión.

No hay persistencia en disco ni base de datos: los datos viven solo mientras
el proceso está en marcha y se pueden borrar en cualquier momento, lo cual es
deliberado dado que los ficheros de pretest pueden contener datos sensibles.

Cada cambio sustituye el dataframe por uno nuevo en vez de modificarlo, así
que para deshacer basta con guardar la referencia al estado anterior.
"""
import copy
import time
import uuid

import pandas as pd

from .stats import as_text, category_order

SESSION_TTL_SECONDS = 4 * 60 * 60  # 4 horas sin usarse
MAX_UNDO = 30
_STATE_KEYS = ("labels", "mrsets", "hidden", "dismissed")

_SESSIONS: dict[str, dict] = {}


def _purge_expired() -> None:
    now = time.time()
    expired = [sid for sid, s in _SESSIONS.items() if now - s["used"] > SESSION_TTL_SECONDS]
    for sid in expired:
        _SESSIONS.pop(sid, None)


def get(session_id: str) -> dict:
    _purge_expired()
    session = _SESSIONS.get(session_id)
    if session is None:
        raise KeyError("La sesión ha caducado. Vuelve a abrir el archivo.")
    session["used"] = time.time()
    return session


def create_session(df: pd.DataFrame, filename: str, labels: dict[str, str] | None = None) -> str:
    _purge_expired()
    session_id = uuid.uuid4().hex
    _SESSIONS[session_id] = {
        "df": df,
        "filename": filename,
        "used": time.time(),
        "labels": dict(labels or {}),
        "mrsets": {},
        "hidden": set(),
        "dismissed": set(),
        "undo": [],
    }
    return session_id


def delete_session(session_id: str) -> None:
    _SESSIONS.pop(session_id, None)


# ---------- Deshacer ----------

def checkpoint(session: dict) -> None:
    """Guarda el estado actual. Se llama justo antes de aplicar un cambio ya validado."""
    session["undo"].append(
        {"df": session["df"], **{k: copy.deepcopy(session[k]) for k in _STATE_KEYS}}
    )
    del session["undo"][:-MAX_UNDO]


def undo(session: dict) -> bool:
    if not session["undo"]:
        return False
    session.update(session["undo"].pop())
    return True


# ---------- Cambios ----------

def rename_column(session: dict, old: str, new: str) -> None:
    session["df"] = session["df"].rename(columns={old: new})
    if old in session["labels"]:
        session["labels"][new] = session["labels"].pop(old)
    if old in session["hidden"]:
        session["hidden"].remove(old)
        session["hidden"].add(new)
    for mrset in session["mrsets"].values():
        mrset["variables"] = [new if v == old else v for v in mrset["variables"]]


def set_column(session: dict, name: str, series: pd.Series) -> None:
    session["df"] = session["df"].assign(**{name: series})


def insert_after(session: dict, reference: str, name: str, series: pd.Series) -> None:
    """Añade una columna justo detrás de aquella de la que procede."""
    df = session["df"].copy(deep=False)
    df.insert(df.columns.get_loc(reference) + 1, name, series)
    session["df"] = df


def relabel(series: pd.Series, mapping: dict[str, str]) -> pd.Series:
    """Cambia el texto de las categorías conservando su orden.

    Si varias categorías pasan a tener la misma etiqueta, la resultante ocupa
    el lugar de la primera de ellas.
    """
    text = as_text(series)
    ordered = category_order(series, text.dropna().unique().tolist())
    categories = list(dict.fromkeys(mapping.get(label, label) for label in ordered))
    renamed = text.map(lambda label: mapping.get(label, label), na_action="ignore")
    return pd.Series(pd.Categorical(renamed, categories=categories, ordered=True), index=series.index)


def without_values(series: pd.Series, values: list[str]) -> pd.Series:
    """Convierte en perdidos los casos que tienen alguno de los valores indicados."""
    cleaned = series.mask(as_text(series).isin(values))
    if isinstance(cleaned.dtype, pd.CategoricalDtype):
        cleaned = cleaned.cat.remove_unused_categories()
    return cleaned
