import type { MissionItem } from "@/types/control";

export type FixedWingSlot = 1 | 2;
export type LatLon = [number, number];

export interface FixedWingRoute {
  slot: FixedWingSlot;
  altitude_m: number;
  path: LatLon[];
  mission_items: MissionItem[];
  lane_count: number;
  distance_m: number;
  estimated_time_s: number | null;
}

export interface FixedWingGridResponse {
  routes: FixedWingRoute[];
  area_m2: number;
  sweep_angle_deg: number;
  warnings: string[];
}

export type FixedWingUploadStatus = "UPLOADING" | "ACCEPTED" | "FAILED";

export interface FixedWingSlotStatus {
  upload?: FixedWingUploadStatus;
  /** Last mode command sent from the swarm dock. */
  mode?: { mode: string; accepted: boolean | null };
  message?: string;
}
