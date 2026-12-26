"""Fixed-wing grid planning and the operator-editable swarm safety limits."""
import math
import random
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.config.settings import Settings
from app.routers import fw_swarm, waypoint_dispatch
from app.services.mission import dubins
from app.services.mission.survey_generator import latlon_to_enu, plan_fixed_wing_grid
from app.services.mission.waypoint_scheduler import WaypointScheduler
from test_waypoint_dispatch import KEY, StubLink, plan

# ~440 m x 330 m rectangle
AREA = [(-7.000, 110.000), (-7.000, 110.004), (-7.003, 110.004), (-7.003, 110.000)]


class FixedWingGridPlanTests(unittest.TestCase):
    def test_two_uavs_get_disjoint_full_length_bands(self):
        plan = plan_fixed_wing_grid(AREA, groups=2, spacing_m=50, sweep_angle_deg=0, lead_in_m=0)
        self.assertEqual(len(plan["paths"]), 2)
        self.assertGreaterEqual(min(plan["lanes"]), 3)
        # Lanes run east-west (sweep 0°), so the bands are separated in latitude.
        lats = [sorted({round(lat, 6) for lat, _ in path}) for path in plan["paths"]]
        self.assertTrue(max(lats[0]) < min(lats[1]) or max(lats[1]) < min(lats[0]))
        # Every pass spans the full width of the rectangle.
        e0, _ = latlon_to_enu(*plan["paths"][0][0], -7.0, 110.0)
        e1, _ = latlon_to_enu(*plan["paths"][0][1], -7.0, 110.0)
        self.assertAlmostEqual(abs(e1 - e0), 441.6, delta=2)

    def test_lead_in_extends_each_pass(self):
        base = plan_fixed_wing_grid(AREA, groups=1, spacing_m=50, sweep_angle_deg=0)["paths"][0]
        led = plan_fixed_wing_grid(AREA, groups=1, spacing_m=50, sweep_angle_deg=0, lead_in_m=30)["paths"][0]
        width = lambda p: abs(latlon_to_enu(*p[1], *p[0])[0])
        self.assertAlmostEqual(width(led) - width(base), 60, delta=0.5)

    def test_bands_are_assigned_to_the_nearest_uav(self):
        south, north = (-7.004, 110.002), (-6.999, 110.002)
        plan = plan_fixed_wing_grid(AREA, groups=2, spacing_m=50, sweep_angle_deg=0, starts=[north, south])
        self.assertGreater(plan["paths"][0][0][0], plan["paths"][1][0][0])

    def test_rejects_degenerate_input(self):
        bowtie = [(-7.0, 110.0), (-7.003, 110.004), (-7.0, 110.004), (-7.003, 110.0)]
        for kwargs in ({"latlon_polygon": AREA[:2]}, {"latlon_polygon": bowtie},
                       {"latlon_polygon": AREA, "spacing_m": 5000}, {"latlon_polygon": AREA, "margin_m": 400}):
            with self.assertRaises(ValueError):
                plan_fixed_wing_grid(**{"groups": 2, "spacing_m": 50, **kwargs})


def headings(path):
    enu = [latlon_to_enu(lat, lon, *path[0]) for lat, lon in path]
    return [math.atan2(b[1] - a[1], b[0] - a[0]) for a, b in zip(enu, enu[1:])]


class DubinsTests(unittest.TestCase):
    def test_paths_reach_the_goal_pose_and_are_never_shorter_than_a_straight_line(self):
        rng = random.Random(7)
        for _ in range(2000):
            q0 = (rng.uniform(-300, 300), rng.uniform(-300, 300), rng.uniform(-7, 7))
            q1 = (rng.uniform(-300, 300), rng.uniform(-300, 300), rng.uniform(-7, 7))
            path = dubins.shortest_path(q0, q1, rng.uniform(5, 100))
            end = dubins.waypoints(q0, path, math.radians(10))[-1]
            self.assertLess(math.dist(end, q1[:2]), 1e-6)
            self.assertGreaterEqual(path.length, math.dist(q0[:2], q1[:2]) - 1e-6)

    def test_u_turn_two_radii_apart_is_a_half_circle(self):
        path = dubins.shortest_path((0, 0, 0), (0, 100, math.pi), 50)
        self.assertEqual(path.word, "LSL")
        self.assertAlmostEqual(path.length, math.pi * 50)
        self.assertGreater(dubins.shortest_path((0, 0, 0), (0, 30, math.pi), 50).length, math.pi * 50)


class DubinsGridTests(unittest.TestCase):
    def test_turns_are_smooth_at_the_configured_resolution(self):
        plan = plan_fixed_wing_grid(AREA, groups=2, spacing_m=60, sweep_angle_deg=0, lead_in_m=20,
                                    turn_radius_m=40, arc_step_deg=15)
        for path in plan["paths"]:
            hs = headings(path)
            worst = max(abs((b - a + math.pi) % (2 * math.pi) - math.pi) for a, b in zip(hs, hs[1:]))
            self.assertLessEqual(math.degrees(worst), 15.5)

    def test_optimized_order_beats_loops_when_lanes_are_tighter_than_2r(self):
        kwargs = dict(latlon_polygon=AREA, groups=1, spacing_m=30, sweep_angle_deg=0, turn_radius_m=50)
        sequential = plan_fixed_wing_grid(**kwargs, lane_order="SEQUENTIAL")["lengths"][0]
        optimized = plan_fixed_wing_grid(**kwargs, lane_order="OPTIMIZED")["lengths"][0]
        straight = plan_fixed_wing_grid(**dict(kwargs, turn_radius_m=0))["lengths"][0]
        self.assertLess(straight, sequential)
        self.assertLess(optimized, sequential * 0.9)


class FixedWingGridApiTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(fw_swarm.router)
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()

    def test_mission_items_are_ready_for_ardupilot_upload(self):
        response = self.client.post("/api/swarm/fw/grid", json={
            "vertices": AREA, "slots": [1, 2], "altitude_m": 80, "altitude_step_m": 15, "lane_spacing_m": 60,
            "takeoff": True, "speed_ms": 18, "end_action": "LOITER"})
        self.assertEqual(response.status_code, 200, response.text)
        routes = response.json()["routes"]
        self.assertEqual([r["slot"] for r in routes], [1, 2])
        self.assertEqual([r["altitude_m"] for r in routes], [80, 95])
        items = routes[0]["mission_items"]
        self.assertEqual([i["seq"] for i in items], list(range(len(items))))
        self.assertEqual([i["command"] for i in items[:3]], [16, 22, 178])
        self.assertEqual(items[0]["frame"], 0)  # home slot
        self.assertEqual(items[-1]["command"], 17)
        self.assertEqual(len(items), len(routes[0]["path"]) + 4)
        self.assertGreater(routes[0]["estimated_time_s"], 0)

    def test_live_positions_pick_each_uavs_band(self):
        response = self.client.post("/api/swarm/fw/grid", json={
            "vertices": AREA, "slots": [1, 2], "lane_spacing_m": 50, "sweep_angle_deg": 0,
            "starts": {"1": [-7.004, 110.002], "2": [-6.999, 110.002]}})
        self.assertEqual(response.status_code, 200, response.text)
        uav1, uav2 = response.json()["routes"]
        self.assertLess(uav1["path"][0][0], uav2["path"][0][0])  # UAV 1 starts south, near its position
        bad = self.client.post("/api/swarm/fw/grid", json={"vertices": AREA, "slots": [1], "starts": {"3": [-7, 110]}})
        self.assertEqual(bad.status_code, 422)

    def test_invalid_geofence_is_a_422(self):
        response = self.client.post("/api/swarm/fw/grid", json={"vertices": AREA, "slots": [1, 2], "lane_spacing_m": 2000})
        self.assertEqual(response.status_code, 422)
        response = self.client.post("/api/swarm/fw/grid", json={"vertices": AREA, "slots": [1, 1]})
        self.assertEqual(response.status_code, 422)


class SafetyLimitsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.settings = Settings(_env_file=None, SWARM_CENTER_LAT=-7, SWARM_CENTER_LON=110, SWARM_RADIUS_M=500,
                                 SWARM_LINK_KEY=KEY, SWARM_OPERATOR_TOKEN="test-token",
                                 SWARM_STORE_PATH=str(Path(self.tmp.name) / "limits.sqlite3"))
        self.scheduler = WaypointScheduler(StubLink(), self.settings)
        self.original = waypoint_dispatch.scheduler_instance, waypoint_dispatch.settings
        waypoint_dispatch.scheduler_instance, waypoint_dispatch.settings = self.scheduler, self.settings
        app = FastAPI()
        app.include_router(waypoint_dispatch.router)
        self.client = TestClient(app)
        self.headers = {"Authorization": "Bearer test-token"}

    def tearDown(self):
        self.client.close()
        waypoint_dispatch.scheduler_instance, waypoint_dispatch.settings = self.original
        self.scheduler.store.close()
        self.tmp.cleanup()

    def test_partial_update_persists_and_requires_operator(self):
        body = {"max_alt_m": 60, "takeoff_alt_m": 8, "apf": {"hysteresis_exit_m": 25}}
        self.assertEqual(self.client.put("/api/swarm/safety", json=body).status_code, 401)
        response = self.client.put("/api/swarm/safety", json=body, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        safety = response.json()["safety"]
        self.assertEqual((safety["max_alt_m"], safety["takeoff_alt_m"], safety["min_alt_m"]), (60, 8, 2))
        self.assertEqual(safety["apf"]["hysteresis_exit_m"], 25)
        reloaded = WaypointScheduler(StubLink(), self.settings)
        try:
            self.assertEqual(reloaded.safety["max_alt_m"], 60)
            self.assertEqual(reloaded.safety["apf"]["hysteresis_exit_m"], 25)
            self.assertEqual(reloaded.safety["center_lat"], -7)
        finally:
            reloaded.store.close()

    def test_inconsistent_or_unsafe_changes_are_rejected(self):
        bad = self.client.put("/api/swarm/safety", json={"min_alt_m": 10, "takeoff_alt_m": 5}, headers=self.headers)
        self.assertEqual(bad.status_code, 422)
        self.client.post("/api/swarm/missions", json=plan(), headers=self.headers)
        conflict = self.client.put("/api/swarm/safety", json={"max_alt_m": 8, "takeoff_alt_m": 5}, headers=self.headers)
        self.assertEqual(conflict.status_code, 409)
        for state in self.scheduler.link.states.values():
            state["armed"] = True
        armed = self.client.put("/api/swarm/safety", json={"min_battery_pct": 30}, headers=self.headers)
        self.assertEqual(armed.status_code, 409)
        self.assertEqual(self.scheduler.safety["min_battery_pct"], 25)


if __name__ == "__main__":
    unittest.main()
