"""Classificação de atividades por regras (processo e/ou título da janela)."""
import re
from functools import lru_cache

PRIVATE_TITLE = "[privado]"


@lru_cache(maxsize=512)
def _regex(pattern: str):
    try:
        return re.compile(pattern, re.IGNORECASE)
    except re.error:
        return None


def rule_matches(rule: dict, process: str, title: str) -> bool:
    field = rule["field"]
    targets = {"process": [process], "title": [title], "any": [process, title]}[field]
    pattern = rule["pattern"]
    mt = rule["match_type"]
    for text in targets:
        text = text or ""
        if mt == "contains" and pattern.casefold() in text.casefold():
            return True
        if mt == "equals" and pattern.casefold() == text.casefold():
            return True
        if mt == "regex":
            rx = _regex(pattern)
            if rx and rx.search(text):
                return True
    return False


def classify(rules: list[dict], process: str, title: str, default: str = "Outros"):
    """Retorna (categoria, ocultar_titulo). Regras já devem vir ordenadas por prioridade.

    A primeira regra que casa define a categoria; qualquer regra com hide_title
    que case oculta o título, mesmo que não seja a que definiu a categoria.
    """
    category = None
    hide = False
    for rule in rules:
        if not rule.get("active", 1):
            continue
        if rule_matches(rule, process, title):
            if category is None:
                category = rule["category"]
            if rule.get("hide_title"):
                hide = True
    return (category or default), hide


def validate_rule(data: dict) -> dict:
    """Valida e normaliza uma regra vinda da interface. Levanta ValueError."""
    field = data.get("field")
    mt = data.get("match_type")
    pattern = (data.get("pattern") or "").strip()
    category = (data.get("category") or "").strip()
    if field not in ("process", "title", "any"):
        raise ValueError("Campo inválido.")
    if mt not in ("contains", "equals", "regex"):
        raise ValueError("Tipo de comparação inválido.")
    if not pattern:
        raise ValueError("Informe o texto ou padrão da regra.")
    if not category:
        raise ValueError("Informe a categoria.")
    if mt == "regex":
        try:
            re.compile(pattern)
        except re.error as e:
            raise ValueError(f"Expressão regular inválida: {e}") from None
    try:
        priority = int(data.get("priority", 100))
    except (TypeError, ValueError):
        raise ValueError("Prioridade deve ser um número.") from None
    return {
        "priority": priority,
        "field": field,
        "match_type": mt,
        "pattern": pattern[:500],
        "category": category[:120],
        "hide_title": 1 if data.get("hide_title") else 0,
        "active": 0 if data.get("active") in (0, False, "0") else 1,
    }
