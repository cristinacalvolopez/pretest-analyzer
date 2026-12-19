import sys
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, File, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import export, mrsets, regression, review, stats, store
from .readers import read_dataset

# Dentro de un ejecutable de PyInstaller, __file__ no apunta a una ruta real
# del disco: los archivos añadidos con --add-data se extraen en sys._MEIPASS.
if getattr(sys, "frozen", False):
    BASE_DIR = Path(sys._MEIPASS)  # type: ignore[attr-defined]
else:
    BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
MAX_UPLOAD_BYTES = 25 * 1024 * 1024  # 25 MB
MAX_OPEN_ANSWERS = 200

app = FastAPI(title="Pretest Analyzer")


@app.middleware("http")
async def revalidate(request: Request, call_next):
    """Evita que el navegador mezcle archivos de una versión anterior de la app."""
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-cache"
    return response


@app.exception_handler(ValueError)
async def value_error(request: Request, exc: ValueError):
    return JSONResponse({"detail": str(exc)}, status_code=400)


def _session(session_id: str) -> dict:
    try:
        return store.get(session_id)
    except KeyError as e:
        raise HTTPException(404, e.args[0])


def _check_vars(session: dict, names: list[str]) -> None:
    for name in names:
        if name not in session["df"].columns:
            raise HTTPException(404, f"No se encuentra la pregunta «{name}».")


def _state(session: dict) -> dict:
    variables = stats.variable_summary(session["df"], session["labels"])
    for v in variables:
        v["hidden"] = v["name"] in session["hidden"]
    return {
        "filename": session["filename"],
        "n_rows": int(len(session["df"])),
        "variables": variables,
        "mrsets": [{"id": k, **m} for k, m in session["mrsets"].items()],
        "notices": review.build_notices(session, variables),
        "can_undo": bool(session["undo"]),
    }


# ---------- Archivo y estado ----------

@app.post("/api/upload")
async def upload(file: UploadFile = File(...)):
    content = await file.read()
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "El archivo supera el límite de 25 MB.")
    try:
        df, labels = read_dataset(file.filename, content)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(400, f"No se pudo leer el archivo: {e}")
    if df.shape[0] == 0 or df.shape[1] == 0:
        raise HTTPException(400, "El archivo no contiene datos.")
    session_id = store.create_session(df, file.filename, labels)
    return {"session_id": session_id, **_state(store.get(session_id))}


@app.delete("/api/{sid}")
async def remove_session(sid: str):
    store.delete_session(sid)
    return {"ok": True}


@app.post("/api/{sid}/undo")
async def undo(sid: str):
    session = _session(sid)
    if not store.undo(session):
        raise ValueError("No hay nada que deshacer.")
    return _state(session)


# ---------- Ver una pregunta ----------

def _question(session: dict, id: str, by: str | None) -> dict:
    """Todo lo necesario para mostrar una pregunta, sola o comparada por grupos."""
    df, labels = session["df"], session["labels"]
    if by:
        _check_vars(session, [by])
        if stats.classify_role(df[by]) != "categorical":
            raise ValueError("Solo se puede comparar por preguntas con categorías.")

    if id.startswith("mr:"):
        mrset = session["mrsets"].get(id[3:])
        if mrset is None:
            raise HTTPException(404, "No se encuentra el conjunto.")
        summary = mrsets.build_summary(df, mrset, labels)
        result = {"kind": "multi", "label": mrset["label"], "type": mrset["type"], **summary}
        if by:
            result["comparison"] = mrsets.compare_summary(df, mrset, labels, by)
    else:
        _check_vars(session, [id])
        role = stats.classify_role(df[id])
        result = stats.describe_numeric(df[id]) if role == "numeric" else stats.describe_categorical(df[id])
        result |= {"kind": role, "name": id, "label": labels.get(id, id)}
        if by == id:
            raise ValueError("Elige una pregunta distinta para comparar.")
        if by and role == "numeric":
            result["comparison"] = stats.compare_means(df, id, by)
        elif by and role == "categorical":
            result["comparison"] = stats.crosstab_chi2(df, id, by)
    result["id"] = id
    if by:
        result |= {"by": by, "by_label": labels.get(by, by)}
    return result


@app.get("/api/{sid}/question")
async def question(sid: str, id: str, by: str | None = None):
    result = _question(_session(sid), id, by)
    if result["kind"] == "open":
        result["frequencies"] = result["frequencies"][:MAX_OPEN_ANSWERS]
    return result


@app.get("/api/{sid}/excel")
async def excel(sid: str, id: str, by: str | None = None):
    content = export.to_excel(_question(_session(sid), id, by))
    return Response(
        content,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment"},
    )


# ---------- Cambiar los datos ----------

class EditRequest(BaseModel):
    var: str
    label: str
    name: str
    mapping: dict[str, str] = {}
    missing: list[str] = []
    as_new: bool = False


@app.post("/api/{sid}/edit")
async def edit(sid: str, p: EditRequest):
    session = _session(sid)
    _check_vars(session, [p.var])
    df = session["df"]
    name, label = p.name.strip(), p.label.strip()
    if not name:
        raise ValueError("El nombre corto no puede quedar vacío.")
    if name in df.columns and (p.as_new or name != p.var):
        raise ValueError(f"Ya hay otra pregunta con el nombre corto «{name}». Escribe uno distinto.")

    series = df[p.var]
    mapping = {k: v.strip() for k, v in p.mapping.items() if v.strip() and v.strip() != k}
    if p.missing:
        series = store.without_values(series, p.missing)
    if mapping:
        series = store.relabel(series, mapping)

    store.checkpoint(session)
    if p.as_new:
        store.insert_after(session, p.var, name, series)
    else:
        if p.missing or mapping:
            store.set_column(session, p.var, series)
        if name != p.var:
            store.rename_column(session, p.var, name)
    session["labels"][name] = label or name
    return {**_state(session), "id": name}


class CutsRequest(BaseModel):
    var: str
    cuts: list[float]
    labels: list[str] = []
    name: str = ""
    label: str = ""
    preview: bool = False


@app.post("/api/{sid}/cuts")
async def cuts(sid: str, p: CutsRequest):
    session = _session(sid)
    _check_vars(session, [p.var])
    df = session["df"]
    if not stats.is_scale(df[p.var]):
        raise ValueError("Solo se pueden agrupar en tramos las preguntas numéricas.")
    points = sorted(set(p.cuts))
    if not points:
        raise ValueError("Escribe al menos un número.")
    if p.preview:
        blank = [str(i) for i in range(len(points) + 1)]
        counts = stats.recode_cuts(df[p.var], points, blank).value_counts()
        clean = df[p.var].dropna()
        return {
            "cuts": points,
            "counts": [int(counts.get(b, 0)) for b in blank],
            "integers": bool((clean == clean.round()).all()),
        }

    labels = [x.strip() for x in p.labels]
    name = p.name.strip()
    if len(labels) != len(points) + 1 or not all(labels):
        raise ValueError("Cada grupo necesita un nombre.")
    if not name or name in df.columns:
        raise ValueError("Escribe un nombre corto que no esté usado.")
    series = stats.recode_cuts(df[p.var], points, labels)
    store.checkpoint(session)
    store.insert_after(session, p.var, name, series)
    session["labels"][name] = p.label.strip() or name
    return {**_state(session), "id": name}


class HideRequest(BaseModel):
    vars: list[str]
    hidden: bool = True


@app.post("/api/{sid}/hide")
async def hide(sid: str, p: HideRequest):
    session = _session(sid)
    _check_vars(session, p.vars)
    store.checkpoint(session)
    if p.hidden:
        session["hidden"].update(p.vars)
    else:
        session["hidden"].difference_update(p.vars)
    return _state(session)


# ---------- Avisos ----------

class NoticeRequest(BaseModel):
    kind: Literal["nonresponse", "empty", "constant", "duplicates"]
    vars: list[str] = []
    action: Literal["apply", "dismiss"]


@app.post("/api/{sid}/notice")
async def notice(sid: str, p: NoticeRequest):
    session = _session(sid)
    _check_vars(session, p.vars)
    df = session["df"]
    store.checkpoint(session)
    if p.action == "dismiss":
        session["dismissed"].update([p.kind] if p.kind == "duplicates" else [f"{p.kind}:{v}" for v in p.vars])
    elif p.kind == "duplicates":
        session["df"] = df[~review.duplicate_rows(df)].reset_index(drop=True)
    elif p.kind == "nonresponse":
        session["df"] = df.assign(
            **{v: store.without_values(df[v], review.nonresponse_values(df[v])) for v in p.vars}
        )
    else:
        session["hidden"].update(p.vars)
    return _state(session)


# ---------- Conjuntos de respuesta múltiple ----------

class MrsetRequest(BaseModel):
    label: str
    type: Literal["dichotomy", "category"]
    variables: list[str]
    dichotomy_value: str = ""


@app.get("/api/{sid}/values")
async def values(sid: str, vars: str):
    """Respuestas distintas de varias preguntas (nombres separados por saltos de línea)."""
    session = _session(sid)
    names = vars.split("\n")
    _check_vars(session, names)
    counts: dict[str, int] = {}
    max_per_var = 0
    for name in names:
        found = stats.as_text(session["df"][name].dropna()).value_counts()
        max_per_var = max(max_per_var, len(found))
        for value, n in found.items():
            counts[value] = counts.get(value, 0) + int(n)
    return {"values": sorted(counts, key=lambda v: -counts[v])[:50], "max_per_var": max_per_var}


@app.post("/api/{sid}/mrset")
async def create_mrset(sid: str, p: MrsetRequest):
    session = _session(sid)
    _check_vars(session, p.variables)
    if not p.label.strip():
        raise ValueError("Escribe un título para la pregunta.")
    if len(p.variables) < 2:
        raise ValueError("Elige al menos dos preguntas.")
    if p.type == "dichotomy" and not p.dichotomy_value.strip():
        raise ValueError("Indica qué respuesta significa que se marcó la opción.")
    store.checkpoint(session)
    used = {int(k[1:]) for k in session["mrsets"]}
    key = f"c{max(used, default=0) + 1}"
    session["mrsets"][key] = {**p.model_dump(), "label": p.label.strip()}
    return {**_state(session), "id": f"mr:{key}"}


@app.delete("/api/{sid}/mrset")
async def remove_mrset(sid: str, id: str):
    session = _session(sid)
    if id not in session["mrsets"]:
        raise HTTPException(404, "No se encuentra el conjunto.")
    store.checkpoint(session)
    session["mrsets"].pop(id)
    return _state(session)


# ---------- Relaciones (regresión) ----------

class ModelRequest(BaseModel):
    dependent: str
    independents: list[str]
    references: dict[str, str] = {}


@app.post("/api/{sid}/model")
async def model(sid: str, p: ModelRequest):
    session = _session(sid)
    _check_vars(session, [p.dependent, *p.independents])
    return regression.run_model(session["df"], p.dependent, p.independents, p.references)


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/")
async def index():
    return FileResponse(STATIC_DIR / "index.html")
