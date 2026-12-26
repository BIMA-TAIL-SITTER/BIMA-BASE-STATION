"""Survey waypoint generation logic."""

import math
from typing import List, Tuple, Optional
from shapely.geometry import Polygon, LineString, Point, MultiLineString
from shapely.affinity import rotate

from app.services.mission import dubins

DEG_TO_RAD = math.pi / 180.0
RAD_TO_DEG = 180.0 / math.pi
EARTH_RADIUS_M = 6371000.0


def latlon_to_enu(lat: float, lon: float, ref_lat: float, ref_lon: float) -> Tuple[float, float]:
    """Convert global (lat/lon) to local ENU relative to a reference point (meters)."""
    d_lat = (lat - ref_lat) * DEG_TO_RAD
    d_lon = (lon - ref_lon) * DEG_TO_RAD

    north = d_lat * EARTH_RADIUS_M
    east = d_lon * EARTH_RADIUS_M * math.cos(ref_lat * DEG_TO_RAD)

    return east, north


def enu_to_latlon(east: float, north: float, ref_lat: float, ref_lon: float) -> Tuple[float, float]:
    """Convert local ENU back to global (lat/lon)."""
    lat = ref_lat + (north / EARTH_RADIUS_M) * RAD_TO_DEG
    lon = ref_lon + (east / (EARTH_RADIUS_M * math.cos(ref_lat * DEG_TO_RAD))) * RAD_TO_DEG
    return lat, lon


def get_longest_edge_angle(poly: Polygon) -> float:
    """Find the angle (in degrees, 0 = East, 90 = North) of the longest edge of the polygon."""
    coords = list(poly.exterior.coords)
    max_len_sq = -1
    best_angle = 0.0

    for i in range(len(coords) - 1):
        x1, y1 = coords[i]
        x2, y2 = coords[i+1]
        dx = x2 - x1
        dy = y2 - y1
        length_sq = dx*dx + dy*dy
        if length_sq > max_len_sq:
            max_len_sq = length_sq
            best_angle = math.degrees(math.atan2(dy, dx))
            
    return best_angle


def generate_lawnmower_path_enu(
    enu_polygon: Polygon,
    spacing_m: float,
    sweep_angle_deg: Optional[float] = None,
    margin_m: float = 0.0
) -> List[Tuple[float, float]]:
    """Generate boustrophedon (lawnmower) path inside a polygon."""
    
    # 1. Apply safety margin (shrink polygon)
    working_poly = enu_polygon
    if margin_m > 0:
        working_poly = enu_polygon.buffer(-margin_m)
        if working_poly.is_empty:
            raise ValueError("Polygon becomes empty after applying safety margin.")

    # 2. Determine sweep angle
    if sweep_angle_deg is None:
        sweep_angle_deg = get_longest_edge_angle(working_poly)
        
    # We want sweep lines to be horizontal, so we rotate the polygon by -sweep_angle_deg
    # This aligns the sweep direction with the X axis.
    rotated_poly = rotate(working_poly, -sweep_angle_deg, origin='centroid', use_radians=False)
    
    # 3. Get bounding box of the rotated polygon
    minx, miny, maxx, maxy = rotated_poly.bounds
    
    # 4. Create horizontal sweep lines
    lines = []
    y = miny + (spacing_m / 2.0)
    while y <= maxy:
        # Create a line strictly wider than the bounding box
        line = LineString([(minx - 100, y), (maxx + 100, y)])
        lines.append(line)
        y += spacing_m

    # 5. Intersect lines with the polygon
    path_segments = []
    for line in lines:
        intersection = rotated_poly.intersection(line)
        if intersection.is_empty:
            continue
            
        if isinstance(intersection, LineString):
            path_segments.append(list(intersection.coords))
        elif isinstance(intersection, MultiLineString):
            for geom in intersection.geoms:
                path_segments.append(list(geom.coords))
                
    if not path_segments:
        return []

    # 6. Order segments in Boustrophedon pattern
    ordered_coords = []
    go_right = True
    
    for segment in path_segments:
        # Sort segment by X coordinate to ensure consistent direction
        sorted_seg = sorted(segment, key=lambda p: p[0])
        
        if go_right:
            ordered_coords.extend(sorted_seg)
        else:
            ordered_coords.extend(reversed(sorted_seg))
            
        go_right = not go_right
        
    # 7. Rotate back to original orientation
    final_path = []
    for (x, y) in ordered_coords:
        pt = rotate(Point(x, y), sweep_angle_deg, origin=working_poly.centroid, use_radians=False)
        final_path.append((pt.x, pt.y))
        
    return final_path


def generate_survey_path_latlon(
    latlon_polygon: List[Tuple[float, float]],
    spacing_m: float,
    sweep_angle_deg: Optional[float] = None,
    margin_m: float = 0.0
) -> List[Tuple[float, float]]:
    """Full pipeline: WGS84 -> ENU -> Generate -> WGS84"""
    
    if len(latlon_polygon) < 3:
        raise ValueError("Polygon must have at least 3 vertices.")
        
    ref_lat, ref_lon = latlon_polygon[0]
    
    enu_coords = [latlon_to_enu(lat, lon, ref_lat, ref_lon) for (lat, lon) in latlon_polygon]
    poly = Polygon(enu_coords)
    
    enu_path = generate_lawnmower_path_enu(poly, spacing_m, sweep_angle_deg, margin_m)
    
    latlon_path = [enu_to_latlon(e, n, ref_lat, ref_lon) for (e, n) in enu_path]
    return latlon_path


def partition_polygon(enu_polygon: Polygon, sweep_angle_deg: float) -> Tuple[Polygon, Polygon]:
    """Split the polygon into two contiguous halves perpendicular to the sweep direction."""
    # Rotate so sweep is horizontal (X axis)
    rotated_poly = rotate(enu_polygon, -sweep_angle_deg, origin='centroid', use_radians=False)
    
    minx, miny, maxx, maxy = rotated_poly.bounds
    mid_x = minx + (maxx - minx) / 2.0
    
    # Create two large boxes for left and right halves
    # Since sweeps are horizontal, left/right split creates contiguous blocks of horizontal sweeps
    left_box = Polygon([
        (minx - 100, miny - 100), (mid_x, miny - 100),
        (mid_x, maxy + 100), (minx - 100, maxy + 100)
    ])
    
    right_box = Polygon([
        (mid_x, miny - 100), (maxx + 100, miny - 100),
        (maxx + 100, maxy + 100), (mid_x, maxy + 100)
    ])
    
    left_part = rotated_poly.intersection(left_box)
    right_part = rotated_poly.intersection(right_box)
    
    # Rotate back
    part1 = rotate(left_part, sweep_angle_deg, origin=enu_polygon.centroid, use_radians=False)
    part2 = rotate(right_part, sweep_angle_deg, origin=enu_polygon.centroid, use_radians=False)
    
    return part1, part2


def calculate_path_distance(path: List[Tuple[float, float]]) -> float:
    dist = 0.0
    for i in range(len(path) - 1):
        dist += math.hypot(path[i+1][0] - path[i][0], path[i+1][1] - path[i][1])
    return dist


def generate_dual_survey_path_latlon(
    latlon_polygon: List[Tuple[float, float]],
    spacing_m: float,
    sweep_angle_deg: Optional[float] = None,
    margin_m: float = 0.0
) -> Tuple[List[Tuple[float, float]], List[Tuple[float, float]]]:
    """Generate two paths for two UAVs from one polygon."""
    
    if len(latlon_polygon) < 3:
        raise ValueError("Polygon must have at least 3 vertices.")
        
    ref_lat, ref_lon = latlon_polygon[0]
    
    enu_coords = [latlon_to_enu(lat, lon, ref_lat, ref_lon) for (lat, lon) in latlon_polygon]
    poly = Polygon(enu_coords)
    
    working_poly = poly
    if margin_m > 0:
        working_poly = poly.buffer(-margin_m)
        if working_poly.is_empty:
            raise ValueError("Polygon becomes empty after applying safety margin.")
            
    if sweep_angle_deg is None:
        sweep_angle_deg = get_longest_edge_angle(working_poly)
        
    part1, part2 = partition_polygon(working_poly, sweep_angle_deg)
    
    path1_enu = generate_lawnmower_path_enu(part1, spacing_m, sweep_angle_deg, 0.0) # margin already applied
    path2_enu = generate_lawnmower_path_enu(part2, spacing_m, sweep_angle_deg, 0.0)
    
    path1_latlon = [enu_to_latlon(e, n, ref_lat, ref_lon) for (e, n) in path1_enu]
    path2_latlon = [enu_to_latlon(e, n, ref_lat, ref_lon) for (e, n) in path2_enu]
    
    return path1_latlon, path2_latlon


# ─── Fixed-wing grid ──────────────────────────────────────────────

def _sweep_lanes(poly: Polygon, spacing_m: float, angle_deg: float):
    """Cut the polygon into parallel lanes in a frame rotated so lanes run along +X.

    Returns [(y, [(x_start, x_end), ...]), ...] ordered by y, with spans ordered by x.
    """
    origin = poly.centroid
    rotated = rotate(poly, -angle_deg, origin=origin, use_radians=False)
    minx, miny, maxx, maxy = rotated.bounds
    lanes = []
    y = miny + spacing_m / 2.0
    while y < maxy:
        cut = rotated.intersection(LineString([(minx - 1.0, y), (maxx + 1.0, y)]))
        pieces = [cut] if isinstance(cut, LineString) else list(getattr(cut, "geoms", []))
        spans = sorted(
            (min(p.coords[0][0], p.coords[-1][0]), max(p.coords[0][0], p.coords[-1][0]))
            for p in pieces if isinstance(p, LineString) and p.length > 0
        )
        if spans:
            lanes.append((y, spans))
        y += spacing_m
    return lanes, origin


def _pass(lane, right: bool, lead_in_m: float):
    """One straight pass over a lane in travel order, extended by lead_in_m at both ends."""
    y, spans = lane
    xs = [x for span in spans for x in span]
    xs[0] -= lead_in_m
    xs[-1] += lead_in_m
    return [(x, y) for x in (xs if right else reversed(xs))]


def _exit_pose(passed):
    return (*passed[-1], 0.0 if passed[-1][0] >= passed[0][0] else math.pi)


def _entry_pose(passed):
    return (*passed[0], 0.0 if passed[-1][0] >= passed[0][0] else math.pi)


def _turn_length(prev, nxt, turn_radius_m: float) -> float:
    """Flown length from the end of one pass to the start of the next."""
    if turn_radius_m <= 0:
        return math.dist(prev[-1], nxt[0])
    return dubins.shortest_path(_exit_pose(prev), _entry_pose(nxt), turn_radius_m).length


def _sequential_passes(lanes, reverse_lanes: bool, start_right: bool, lead_in_m: float):
    """Classic boustrophedon: every lane in order, alternating direction."""
    ordered = list(reversed(lanes)) if reverse_lanes else lanes
    return [_pass(lane, (i % 2 == 0) == start_right, lead_in_m) for i, lane in enumerate(ordered)]


def _greedy_passes(lanes, first: int, start_right: bool, lead_in_m: float, turn_radius_m: float):
    """Fly next whichever lane/direction is cheapest to reach by Dubins turn.

    When lanes are closer than 2R this naturally skips lanes instead of flying loops.
    """
    candidates = {(i, right): _pass(lane, right, lead_in_m) for i, lane in enumerate(lanes) for right in (True, False)}
    passes = [candidates[first, start_right]]
    remaining = set(range(len(lanes))) - {first}
    while remaining:
        _, i, right = min((_turn_length(passes[-1], candidates[i, r], turn_radius_m), i, r)
                          for i in remaining for r in (True, False))
        passes.append(candidates[i, right])
        remaining.remove(i)
    return passes


def _connect(passes, turn_radius_m: float, arc_step_rad: float):
    """Join passes with Dubins turns (or straight hops when the radius is 0)."""
    points = list(passes[0])
    for prev, nxt in zip(passes, passes[1:]):
        if turn_radius_m > 0:
            q0 = _exit_pose(prev)
            turn = dubins.shortest_path(q0, _entry_pose(nxt), turn_radius_m)
            points.extend(dubins.waypoints(q0, turn, arc_step_rad)[:-1])  # last point is nxt[0]
        points.extend(nxt)
    return points


def _split_lanes(lanes, groups: int):
    """Split lanes into contiguous bands of near-equal flight length."""
    if groups == 1:
        return [lanes]
    if len(lanes) < groups:
        raise ValueError("Area terlalu kecil untuk dibagi ke dua UAV; perkecil lebar lintasan")
    lengths = [sum(x1 - x0 for x0, x1 in spans) for _, spans in lanes]
    total = sum(lengths)
    best_k, best_diff, running = 1, float("inf"), 0.0
    for k in range(1, len(lanes)):
        running += lengths[k - 1]
        diff = abs(2 * running - total)
        if diff < best_diff:
            best_k, best_diff = k, diff
    return [lanes[:best_k], lanes[best_k:]]


def plan_fixed_wing_grid(
    latlon_polygon: List[Tuple[float, float]],
    groups: int,
    spacing_m: float,
    sweep_angle_deg: Optional[float] = None,
    margin_m: float = 0.0,
    lead_in_m: float = 0.0,
    starts: Optional[List[Optional[Tuple[float, float]]]] = None,
    turn_radius_m: float = 0.0,
    arc_step_deg: float = 15.0,
    lane_order: str = "SEQUENTIAL",
):
    """Grid survey for 1–2 fixed-wing UAVs.

    Each UAV gets a contiguous band of full-length lanes (never a half of every lane), so
    lead-in extensions stay inside its own band. With turn_radius_m > 0 the turns between
    passes are Dubins paths sampled every arc_step_deg; lane_order "OPTIMIZED" also tries
    a greedy Dubins-cost ordering and keeps whichever is shorter. Bands are assigned and
    oriented to minimise flown distance including the entry leg from each start position.
    Returns dict(paths=[[(lat, lon), ...] per group], lanes=[count], lengths=[m], area_m2, sweep_angle_deg).
    """
    if len(latlon_polygon) < 3:
        raise ValueError("Geofence membutuhkan minimal 3 titik")
    if groups not in (1, 2):
        raise ValueError("Grid fixed-wing mendukung 1 atau 2 UAV")
    if lane_order not in ("SEQUENTIAL", "OPTIMIZED"):
        raise ValueError("lane_order harus SEQUENTIAL atau OPTIMIZED")

    ref_lat, ref_lon = latlon_polygon[0]
    poly = Polygon([latlon_to_enu(lat, lon, ref_lat, ref_lon) for lat, lon in latlon_polygon])
    if not poly.is_valid:
        raise ValueError("Geofence tidak valid: sisi poligon saling berpotongan")
    working = poly.buffer(-margin_m) if margin_m > 0 else poly
    if working.is_empty:
        raise ValueError("Area habis setelah dikurangi margin; perkecil margin")

    angle = get_longest_edge_angle(poly) if sweep_angle_deg is None else sweep_angle_deg
    lanes, origin = _sweep_lanes(working, spacing_m, angle)
    if not lanes:
        raise ValueError("Tidak ada lintasan yang muat; perkecil lebar lintasan")
    bands = _split_lanes(lanes, groups)
    arc_step_rad = math.radians(arc_step_deg)

    def to_latlon(points):
        line = rotate(LineString(points), angle, origin=origin, use_radians=False)
        path = []
        for e, n in line.coords:
            if not path or math.dist(path[-1][1], (e, n)) > 0.5:
                path.append((enu_to_latlon(e, n, ref_lat, ref_lon), (e, n)))
        return [latlon for latlon, _ in path], calculate_path_distance([enu for _, enu in path])

    def band_variants(band):
        orders = [_sequential_passes(band, rev, right, lead_in_m) for rev in (False, True) for right in (True, False)]
        if lane_order == "OPTIMIZED" and len(band) > 2:
            orders += [_greedy_passes(band, first, right, lead_in_m, turn_radius_m)
                       for first in (0, len(band) - 1) for right in (True, False)]
        return [to_latlon(_connect(passes, turn_radius_m, arc_step_rad)) for passes in orders]

    variants = [band_variants(band) for band in bands]
    starts = list(starts or [])[:groups] + [None] * groups

    def cost(variant, start):
        path, length = variant
        if start is None:
            return length
        e, n = latlon_to_enu(path[0][0], path[0][1], start[0], start[1])
        return length + math.hypot(e, n)

    def best(band_index, start):
        return min(variants[band_index], key=lambda variant: cost(variant, start))

    orders = [list(range(groups))]
    if groups == 2:
        orders.append([1, 0])
    # order[i] = band flown by group i (UAV i in the caller's slot order).
    order = min(orders, key=lambda o: sum(cost(best(b, starts[i]), starts[i]) for i, b in enumerate(o)))
    chosen = [best(b, starts[i]) for i, b in enumerate(order)]
    return {
        "paths": [path for path, _ in chosen],
        "lengths": [length for _, length in chosen],
        "lanes": [len(bands[b]) for b in order],
        "area_m2": working.area,
        "sweep_angle_deg": angle,
    }
