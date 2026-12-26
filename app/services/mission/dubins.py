"""Dubins paths: shortest curvature-bounded paths between two poses.

Poses are (x, y, heading_rad) in a local metric frame, heading measured from +X
counter-clockwise. Follows the six-word formulation of Shkel & Lumelsky (2001) as
implemented in Andrew Walker's dubins.c; words are LSL, LSR, RSL, RSR, RLR, LRL
with L = counter-clockwise arc, R = clockwise arc, S = straight.
"""

from __future__ import annotations

import math
from typing import List, NamedTuple, Optional, Tuple

TWO_PI = 2.0 * math.pi

Pose = Tuple[float, float, float]


class DubinsPath(NamedTuple):
    word: str                                   # e.g. "LSR"
    params: Tuple[float, float, float]          # normalised segment lengths (radius = 1)
    rho: float                                  # turn radius (m)

    @property
    def length(self) -> float:
        return sum(self.params) * self.rho


def _mod2pi(angle: float) -> float:
    return angle - TWO_PI * math.floor(angle / TWO_PI)


def _words(alpha: float, beta: float, d: float):
    sa, sb, ca, cb = math.sin(alpha), math.sin(beta), math.cos(alpha), math.cos(beta)
    c_ab = math.cos(alpha - beta)

    p_sq = 2 + d * d - 2 * c_ab + 2 * d * (sa - sb)
    if p_sq >= 0:
        tmp = math.atan2(cb - ca, d + sa - sb)
        yield "LSL", (_mod2pi(tmp - alpha), math.sqrt(p_sq), _mod2pi(beta - tmp))

    p_sq = 2 + d * d - 2 * c_ab + 2 * d * (sb - sa)
    if p_sq >= 0:
        tmp = math.atan2(ca - cb, d - sa + sb)
        yield "RSR", (_mod2pi(alpha - tmp), math.sqrt(p_sq), _mod2pi(tmp - beta))

    p_sq = -2 + d * d + 2 * c_ab + 2 * d * (sa + sb)
    if p_sq >= 0:
        p = math.sqrt(p_sq)
        tmp = math.atan2(-ca - cb, d + sa + sb) - math.atan2(-2.0, p)
        yield "LSR", (_mod2pi(tmp - alpha), p, _mod2pi(tmp - beta))

    p_sq = -2 + d * d + 2 * c_ab - 2 * d * (sa + sb)
    if p_sq >= 0:
        p = math.sqrt(p_sq)
        tmp = math.atan2(ca + cb, d - sa - sb) - math.atan2(2.0, p)
        yield "RSL", (_mod2pi(alpha - tmp), p, _mod2pi(beta - tmp))

    tmp = (6.0 - d * d + 2 * c_ab + 2 * d * (sa - sb)) / 8.0
    if abs(tmp) <= 1:
        phi = math.atan2(ca - cb, d - sa + sb)
        p = _mod2pi(TWO_PI - math.acos(tmp))
        t = _mod2pi(alpha - phi + _mod2pi(p / 2.0))
        yield "RLR", (t, p, _mod2pi(alpha - beta - t + _mod2pi(p)))

    tmp = (6.0 - d * d + 2 * c_ab + 2 * d * (sb - sa)) / 8.0
    if abs(tmp) <= 1:
        phi = math.atan2(ca - cb, d + sa - sb)
        p = _mod2pi(TWO_PI - math.acos(tmp))
        t = _mod2pi(-alpha - phi + p / 2.0)
        yield "LRL", (t, p, _mod2pi(_mod2pi(beta) - alpha - t + _mod2pi(p)))


def shortest_path(q0: Pose, q1: Pose, rho: float) -> DubinsPath:
    """Shortest Dubins path from q0 to q1 with minimum turn radius rho (> 0)."""
    if rho <= 0:
        raise ValueError("Turn radius must be positive")
    dx, dy = q1[0] - q0[0], q1[1] - q0[1]
    d = math.hypot(dx, dy) / rho
    theta = _mod2pi(math.atan2(dy, dx)) if d > 0 else 0.0
    alpha, beta = _mod2pi(q0[2] - theta), _mod2pi(q1[2] - theta)
    best: Optional[DubinsPath] = None
    for word, params in _words(alpha, beta, d):
        if best is None or sum(params) < sum(best.params):
            best = DubinsPath(word, params, rho)
    if best is None:  # cannot happen for valid input: LSL/RSR always exist for some config
        raise ValueError("No Dubins path found")
    return best


def _advance(pose: Pose, kind: str, t: float) -> Pose:
    """Move along one segment of normalised length t (radius 1)."""
    x, y, th = pose
    if kind == "L":
        return x + math.sin(th + t) - math.sin(th), y - math.cos(th + t) + math.cos(th), th + t
    if kind == "R":
        return x - math.sin(th - t) + math.sin(th), y + math.cos(th - t) - math.cos(th), th - t
    return x + math.cos(th) * t, y + math.sin(th) * t, th


def waypoints(q0: Pose, path: DubinsPath, arc_step_rad: float) -> List[Tuple[float, float]]:
    """Points along the path after q0, ending exactly at its goal.

    Straight segments contribute only their end point; arcs are split so no two
    consecutive points are more than arc_step_rad of heading apart.
    """
    rho = path.rho
    norm: Pose = (0.0, 0.0, q0[2])
    points = []
    for kind, length in zip(path.word, path.params):
        if length < 1e-9:
            continue
        steps = 1 if kind == "S" else max(1, math.ceil(length / arc_step_rad - 1e-9))
        for k in range(1, steps + 1):
            x, y, _ = _advance(norm, kind, length * k / steps)
            points.append((q0[0] + x * rho, q0[1] + y * rho))
        norm = _advance(norm, kind, length)
    return points
