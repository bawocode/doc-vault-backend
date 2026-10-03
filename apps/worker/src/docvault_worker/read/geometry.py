"""Page geometry: PDF user space (bottom-left origin, unrotated) → normalised display space."""

from dataclasses import dataclass


@dataclass(frozen=True)
class Word:
    """A word's char range in the page text and its box in display space, in 0–1 top-left coords."""

    start: int
    end: int
    x0: float
    y0: float
    x1: float
    y1: float

    def as_row(self) -> list[float]:
        return [
            self.start,
            self.end,
            round(self.x0, 4),
            round(self.y0, 4),
            round(self.x1, 4),
            round(self.y1, 4),
        ]


def to_display(
    box: tuple[float, float, float, float], width: float, height: float, rotation: int
) -> tuple[float, float, float, float]:
    """`box` = (left, bottom, right, top) in unrotated PDF points; `/Rotate` is clockwise.

    Returns (x0, y0, x1, y1) normalised to the rotated (displayed) page, top-left origin — the same space
    the viewer renders, so highlight rects line up on every platform (ADR-0003).
    """
    left, bottom, right, top = box
    corners = [(left, height - top), (right, height - bottom)]  # unrotated, top-left origin (u, v)
    if rotation == 90:
        pts = [(height - v, u) for u, v in corners]
        dw, dh = height, width
    elif rotation == 180:
        pts = [(width - u, height - v) for u, v in corners]
        dw, dh = width, height
    elif rotation == 270:
        pts = [(v, width - u) for u, v in corners]
        dw, dh = height, width
    else:
        pts = corners
        dw, dh = width, height
    xs = [p[0] / dw for p in pts]
    ys = [p[1] / dh for p in pts]
    return _clamp(min(xs)), _clamp(min(ys)), _clamp(max(xs)), _clamp(max(ys))


def _clamp(n: float) -> float:
    return min(max(n, 0.0), 1.0)
