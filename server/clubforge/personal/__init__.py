"""Programme und Assistenten handeln als eine Person (Entwurf 0.9 § 4 und 5): Zugang, Keys, Funktionen."""

from typing import Literal, get_args

from ..plugins.scopes import Label

MODULE = "personal_api"
Right = Literal["read", "write", "people", "publish"]
RIGHTS: tuple[Right, ...] = get_args(Right)
RIGHT_LABEL: dict[str, Label] = {
    "read": Label("Lesen", "Read"),
    "write": Label("Schreiben", "Write"),
    "people": Label("Mitglieder und Teilnehmende", "Members and participants"),
    "publish": Label("Neuigkeiten veröffentlichen", "Publish news"),
}


def target(right: str) -> str:
    """Ziel der Freigabe in `access_grant`"""
    return f"personal:{right}"
