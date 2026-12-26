"""No-crossing rule: the horizontal paths of different UAVs must never cross and must
stay at least min_separation_m apart. The check is purely geometric (whole path against
whole path), so it holds no matter how the timing of the UAVs drifts."""
from __future__ import annotations

import itertools
import math
import time

import numpy as np


def _point_segment(p, a, b) -> float:
    ab = b - a
    length_sq = float(ab @ ab)
    t = 0.0 if length_sq == 0 else min(1.0, max(0.0, float((p - a) @ ab) / length_sq))
    return float(np.linalg.norm(p - a - t * ab))


def _side(a, b, p) -> float:
    return float(np.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])))


def segment_distance(a, b, c, d) -> float:
    """Distance between segments ab and cd in the horizontal plane; 0 when they cross."""
    if _side(a, b, c) * _side(a, b, d) < 0 and _side(c, d, a) * _side(c, d, b) < 0:
        return 0.0
    return min(_point_segment(a, c, d), _point_segment(b, c, d),
               _point_segment(c, a, b), _point_segment(d, a, b))


def path_distance(p, q) -> float:
    """Minimum distance between two polylines (n, 2). A single point is a parked UAV."""
    def segments(path):
        return list(zip(path, path[1:])) or [(path[0], path[0])]
    return min(segment_distance(a, b, c, d) for a, b in segments(p) for c, d in segments(q))


class SeparationRule:
    def __init__(self, waypoints, starts, prefixes, min_separation_m, return_to_start):
        self.points = np.asarray(waypoints)[:, :2]
        # prefixes[a]: where UAV a is now, when it is still flying towards its start node.
        self.heads = [[*(np.asarray(p)[:2] for p in prefix), np.asarray(start)[:2]]
                      for prefix, start in zip(prefixes, starts)]
        self.minimum = min_separation_m
        self.return_to_start = return_to_start

    def path(self, agent, route):
        head = self.heads[agent]
        tail = [head[-1]] if self.return_to_start and len(route) else []
        return [*head, *(self.points[i] for i in route), *tail]

    def allows(self, routes) -> bool:
        paths = [self.path(a, r) for a, r in enumerate(routes)]
        return all(path_distance(p, q) >= self.minimum for p, q in itertools.combinations(paths, 2))


def _score(costs, offsets, routes):
    durations = [o + c.route_duration(r) for c, r, o in zip(costs, routes, offsets)]
    return max(durations), sum(durations)


def exhaustive(costs, offsets, rule):
    """Best allowed plan over every split and every order. Only for small n, two UAVs."""
    n = costs[0].n
    cache = [{}, {}]

    def duration(a, route):
        if route not in cache[a]:
            cache[a][route] = offsets[a] + costs[a].route_duration(route)
        return cache[a][route]

    best, best_routes = (math.inf, math.inf), None
    for order in itertools.permutations(range(n)):
        for cut in range(n + 1):
            routes = (order[:cut], order[cut:])
            first, second = duration(0, routes[0]), duration(1, routes[1])
            score = (max(first, second), first + second)
            if score < best and rule.allows(routes):
                best, best_routes = score, [list(r) for r in routes]
    return best_routes


def sweep(costs, offsets, rule, route_one, time_limit_s, angles=24):
    """Heuristic for larger n, two UAVs: cut the waypoints with straight lines in many
    directions, give one side to each UAV, route each side alone and keep the best
    plan that passes the rule. Cuts closest to an even split are tried first."""
    n = costs[0].n
    deadline = time.monotonic() + time_limit_s
    cache, seen = {}, set()
    best, best_routes = (math.inf, math.inf), None
    orders = [np.argsort(rule.points @ np.array([math.cos(t), math.sin(t)]), kind="stable")
              for t in np.linspace(0, 2 * math.pi, angles, endpoint=False)]
    for cut in sorted(range(n + 1), key=lambda c: abs(2 * c - n)):
        for order in orders:  # opposite directions swap which UAV gets which side
            if time.monotonic() >= deadline:
                return best_routes
            sides = (tuple(sorted(int(i) for i in order[:cut])), tuple(sorted(int(i) for i in order[cut:])))
            if sides in seen:
                continue
            seen.add(sides)
            routes = []
            for a, side in enumerate(sides):
                if (a, side) not in cache:
                    cache[a, side] = route_one(a, side)
                routes.append(cache[a, side])
            score = _score(costs, offsets, routes)
            if score < best and rule.allows(routes):
                best, best_routes = score, routes
    return best_routes
