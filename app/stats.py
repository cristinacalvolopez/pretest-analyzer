"""Estadística descriptiva, comparaciones entre grupos y recodificación."""
import numpy as np
import pandas as pd
from scipy import stats as scipy_stats
from statsmodels.stats.oneway import anova_oneway

CATEGORICAL_MAX_UNIQUE = 10
OPEN_MIN_UNIQUE = 20


def value_text(value) -> str:
    """Texto de un valor, sin el ".0" de los enteros leídos como decimales.

    Una columna de unos con celdas vacías se lee como 1.0; para quien usa la
    aplicación ese valor es "1".
    """
    if isinstance(value, (float, np.floating)) and float(value).is_integer():
        return str(int(value))
    return str(value)


def as_text(series: pd.Series) -> pd.Series:
    """Pasa los valores a texto con `value_text`, conservando los perdidos."""
    return series.astype(object).map(value_text, na_action="ignore")


def _is_open(series: pd.Series) -> bool:
    """Texto libre, fechas o identificadores: casi cada caso tiene un valor distinto."""
    if isinstance(series.dtype, pd.CategoricalDtype):
        return False
    valid = series.dropna().astype(str).str.strip()
    valid = valid[valid != ""]
    n_unique = valid.nunique()
    return n_unique > OPEN_MIN_UNIQUE and n_unique > len(valid) / 2


def is_scale(series: pd.Series) -> bool:
    """Numérica con más de dos valores: admite media aunque se trate como categórica."""
    return (
        pd.api.types.is_numeric_dtype(series)
        and not pd.api.types.is_bool_dtype(series)
        and series.nunique(dropna=True) > 2
    )


def classify_role(series: pd.Series) -> str:
    """Clasifica una variable como 'numeric', 'categorical' u 'open'.

    Numéricas con pocos valores distintos (p. ej. escalas Likert) se tratan
    como categóricas, que es lo útil para tablas de frecuencias y chi-cuadrado;
    `is_scale` indica si además tiene sentido calcular su media. Las abiertas
    (texto libre, fechas, identificadores) no sirven para cruces ni modelos.
    """
    if pd.api.types.is_bool_dtype(series):
        return "categorical"
    if pd.api.types.is_numeric_dtype(series):
        if series.nunique(dropna=True) > CATEGORICAL_MAX_UNIQUE:
            return "numeric"
        return "categorical"
    return "open" if _is_open(series) else "categorical"


def variable_summary(df: pd.DataFrame, labels: dict[str, str] | None = None) -> list[dict]:
    labels = labels or {}
    out = []
    for col in df.columns:
        s = df[col]
        out.append(
            {
                "name": col,
                "label": labels.get(col, col),
                "role": classify_role(s),
                "is_scale": is_scale(s),
                "dtype": str(s.dtype),
                "n": int(s.shape[0]),
                "n_missing": int(s.isna().sum()),
                "n_unique": int(s.nunique(dropna=True)),
            }
        )
    return out


def _numeric_stats(clean: pd.Series) -> dict:
    return {
        "mean": float(clean.mean()),
        "sd": float(clean.std()) if len(clean) > 1 else 0.0,
        "min": float(clean.min()),
        "p25": float(clean.quantile(0.25)),
        "median": float(clean.median()),
        "p75": float(clean.quantile(0.75)),
        "max": float(clean.max()),
    }


def _nice_bins(clean: pd.Series) -> list[dict]:
    """Agrupa en tramos redondos (de 1, 2, 5, 10, 20…), fáciles de leer."""
    low, high = float(clean.min()), float(clean.max())
    integers = bool((clean == clean.round()).all())
    if low == high:
        return [{"from": low, "to": high, "single": True, "count": int(len(clean))}]
    if integers and high - low <= 14:
        step = 1.0
    else:
        raw = (high - low) / 10
        base = 10 ** np.floor(np.log10(raw))
        step = float(next(m * base for m in (1, 2, 5, 10) if m * base >= raw * 0.999))
        if integers:
            step = max(step, 1.0)
    first = np.floor(low / step)
    index = np.floor(clean / step + 1e-9) - first
    n_bins = int(index.max()) + 1
    counts = np.bincount(index.astype(int), minlength=n_bins)
    single = integers and step == 1
    bins = []
    for k in range(n_bins):
        start = round((first + k) * step, 10)
        end = round(start + step, 10)
        bins.append(
            {"from": start, "to": end - 1 if integers else end, "single": single, "count": int(counts[k])}
        )
    return bins


def describe_numeric(series: pd.Series) -> dict:
    clean = series.dropna().astype(float)
    clean = clean[np.isfinite(clean)]
    stats_dict = {"n": int(series.shape[0]), "missing": int(series.isna().sum())}
    if clean.empty:
        return {"role": "numeric", "stats": stats_dict, "bins": []}
    stats_dict.update(_numeric_stats(clean))
    return {"role": "numeric", "stats": stats_dict, "bins": _nice_bins(clean)}


def category_order(series: pd.Series, labels: list[str]) -> list[str]:
    """Ordena etiquetas de categorías de forma lógica en vez de por frecuencia.

    Si la serie es de tipo categórico (variables con etiquetas de valor de
    Stata/SPSS), se respeta el orden de los códigos originales. En caso
    contrario, se ordena numéricamente cuando las etiquetas son números
    (p. ej. escalas 0-10 leídas de Excel) y, si no, alfabéticamente.
    """
    if isinstance(series.dtype, pd.CategoricalDtype):
        rank = {value_text(c): i for i, c in enumerate(series.dtype.categories)}
        return sorted(labels, key=lambda label: rank.get(label, len(rank)))

    def sort_key(label: str):
        try:
            return (0, float(label))
        except ValueError:
            return (1, label.lower())

    return sorted(labels, key=sort_key)


def describe_categorical(series: pd.Series) -> dict:
    n = int(series.shape[0])
    missing = int(series.isna().sum())
    vc = as_text(series.dropna()).value_counts()
    total = int(vc.sum())

    ordered_labels = category_order(series, list(vc.index))

    frequencies = [
        {
            "label": label,
            "count": int(vc[label]),
            "pct": (float(vc[label]) / total * 100) if total else 0.0,
        }
        for label in ordered_labels
    ]

    stats_dict = {"n": n, "missing": missing, "n_unique": int(series.nunique(dropna=True))}
    if is_scale(series):
        stats_dict.update(_numeric_stats(series.dropna().astype(float)))

    return {
        "role": classify_role(series),
        "stats": stats_dict,
        "frequencies": frequencies,
    }


def crosstab_chi2(df: pd.DataFrame, var1: str, var2: str) -> dict:
    sub = df[[var1, var2]].dropna()
    s1 = as_text(sub[var1])
    s2 = as_text(sub[var2])
    table = pd.crosstab(s1, s2)

    if table.shape[0] < 2 or table.shape[1] < 2:
        raise ValueError(
            "No se puede comparar: entre quienes responden a las dos preguntas, una de ellas tiene una sola respuesta."
        )

    row_order = category_order(df[var1], list(table.index))
    col_order = category_order(df[var2], list(table.columns))
    table = table.reindex(index=row_order, columns=col_order)

    chi2, p_value, dof, expected = scipy_stats.chi2_contingency(table)
    n = table.values.sum()
    min_dim = min(table.shape) - 1
    cramers_v = float(np.sqrt((chi2 / n) / min_dim)) if min_dim > 0 and n > 0 else 0.0

    col_totals = table.sum(axis=0)
    col_pct = table.div(col_totals.replace(0, np.nan), axis=1).fillna(0) * 100

    return {
        "var1": var1,
        "var2": var2,
        "row_labels": [str(x) for x in table.index.tolist()],
        "col_labels": [str(x) for x in table.columns.tolist()],
        "table": table.values.tolist(),
        "col_pct": [[float(v) for v in row] for row in col_pct.values.tolist()],
        "row_totals": table.sum(axis=1).tolist(),
        "col_totals": col_totals.tolist(),
        "total": int(n),
        "chi2": {
            "statistic": float(chi2),
            "dof": int(dof),
            "p_value": float(p_value),
            "significant_at_05": bool(p_value < 0.05),
        },
        "cramers_v": cramers_v,
        "expected": [[float(v) for v in row] for row in expected],
        "low_expected_warning": bool((expected < 5).any()),
    }


def compare_means(df: pd.DataFrame, var: str, by: str) -> dict:
    """Media de una variable numérica en cada grupo, con el ANOVA de Welch.

    La versión de Welch no supone que todos los grupos tengan la misma varianza.
    """
    sub = df[[var, by]].dropna()
    groups_text = as_text(sub[by])
    labels = category_order(df[by], groups_text.unique().tolist())
    values = {g: sub.loc[groups_text == g, var].astype(float) for g in labels}
    groups = [
        {"label": g, "n": int(len(x)), "mean": float(x.mean()), "sd": float(x.std()) if len(x) > 1 else None}
        for g, x in values.items()
    ]
    result = {"groups": groups, "test": None}

    usable = [x for x in values.values() if len(x) > 1 and x.var() > 0]
    if len(usable) >= 2 and len(usable) == len(values):
        test = anova_oneway(usable, use_var="unequal")
        pooled = pd.concat(usable)
        between = sum(len(x) * (x.mean() - pooled.mean()) ** 2 for x in usable)
        result["test"] = {
            "statistic": float(test.statistic),
            "df1": float(test.df_num),
            "df2": float(test.df_denom),
            "p_value": float(test.pvalue),
            "eta2": float(between / ((pooled - pooled.mean()) ** 2).sum()),
        }
    return result


def recode_cuts(series: pd.Series, cuts: list[float], labels: list[str]) -> pd.Series:
    """Agrupa una variable numérica en tramos; cada corte es el inicio del tramo siguiente.

    Dos tramos con la misma etiqueta forman una sola categoría.
    """
    codes = pd.cut(series.astype(float), [-np.inf, *cuts, np.inf], right=False, labels=False)
    text = codes.map(lambda c: labels[int(c)], na_action="ignore").astype(object)
    categories = list(dict.fromkeys(labels))
    return pd.Series(pd.Categorical(text, categories=categories, ordered=True), index=series.index)
