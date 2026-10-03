"""Language detection → Postgres text-search configuration (GAP-9)."""

from functools import lru_cache

from lingua import IsoCode639_1, Language, LanguageDetector, LanguageDetectorBuilder

# Languages with a built-in Postgres FTS configuration. Anything else uses 'simple'.
PG_CONFIG: dict[Language, str] = {
    Language.ENGLISH: "english",
    Language.FRENCH: "french",
    Language.GERMAN: "german",
    Language.SPANISH: "spanish",
    Language.ITALIAN: "italian",
    Language.PORTUGUESE: "portuguese",
    Language.DUTCH: "dutch",
    Language.SWEDISH: "swedish",
    Language.BOKMAL: "norwegian",
    Language.DANISH: "danish",
    Language.FINNISH: "finnish",
    Language.RUSSIAN: "russian",
    Language.TURKISH: "turkish",
    Language.HUNGARIAN: "hungarian",
    Language.ROMANIAN: "romanian",
    Language.INDONESIAN: "indonesian",
}


@lru_cache(maxsize=1)
def _detector() -> LanguageDetector:
    return LanguageDetectorBuilder.from_languages(*PG_CONFIG.keys(), Language.YORUBA).build()


def detect(text: str) -> tuple[str | None, str]:
    """Returns (ISO 639-1 code or None, Postgres regconfig). Uses up to 20k chars of sample text."""
    sample = text[:20_000].strip()
    if len(sample) < 20:
        return None, "simple"
    lang = _detector().detect_language_of(sample)
    if lang is None:
        return None, "simple"
    iso: IsoCode639_1 = lang.iso_code_639_1
    return iso.name.lower(), PG_CONFIG.get(lang, "simple")
