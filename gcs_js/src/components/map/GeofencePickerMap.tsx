"use client";

import { useEffect } from "react";
import "leaflet/dist/leaflet.css";
import { Circle, CircleMarker, MapContainer, TileLayer, Tooltip, useMap, useMapEvents } from "react-leaflet";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const DEFAULT_CENTER: [number, number] = [-7.7956, 110.3695];

export interface GeofencePickerDrone {
  id: number;
  lat: number;
  lon: number;
  color: string;
}

interface GeofencePickerMapProps {
  center: [number, number] | null;
  radiusM: number;
  /** The circle the base station currently enforces, drawn underneath the draft. */
  applied: { center: [number, number]; radiusM: number } | null;
  drones: GeofencePickerDrone[];
  onPick: (lat: number, lon: number) => void;
}

function ClickToPick({ onPick }: { onPick: GeofencePickerMapProps["onPick"] }) {
  useMapEvents({ click(event) { onPick(event.latlng.lat, event.latlng.lng); } });
  return null;
}

function FollowCenter({ center }: { center: [number, number] | null }) {
  const map = useMap();
  useEffect(() => {
    if (center && !map.getBounds().contains(center)) map.panTo(center);
  }, [map, center]);
  return null;
}

/** Small offline map on /swarm-config: click to place the copter geofence centre. */
export default function GeofencePickerMap({ center, radiusM, applied, drones, onPick }: GeofencePickerMapProps) {
  return <MapContainer className="geofence-picker-map" center={center ?? applied?.center ?? DEFAULT_CENTER} zoom={16} maxZoom={22}>
    <TileLayer url={`${API_BASE}/api/peta/ubin/{z}/{x}/{y}.png`} maxZoom={22} maxNativeZoom={19} attribution="Peta Offline MBTiles GCS" />
    <ClickToPick onPick={onPick} />
    <FollowCenter center={center} />
    {applied && <Circle center={applied.center} radius={applied.radiusM}
      pathOptions={{ color: "#38bdf8", weight: 1.5, dashArray: "6,6", fillOpacity: 0.04 }} />}
    {center && radiusM > 0 && <Circle center={center} radius={radiusM}
      pathOptions={{ color: "#fbbf24", weight: 2, fillOpacity: 0.08 }} />}
    {center && <CircleMarker center={center} radius={5} pathOptions={{ color: "#fbbf24", fillOpacity: 1 }} />}
    {drones.map((drone) => <CircleMarker key={drone.id} center={[drone.lat, drone.lon]} radius={6}
      pathOptions={{ color: "#fff", weight: 2, fillColor: drone.color, fillOpacity: 1 }}>
      <Tooltip direction="top">UAV {String(drone.id).padStart(2, "0")}</Tooltip>
    </CircleMarker>)}
  </MapContainer>;
}
