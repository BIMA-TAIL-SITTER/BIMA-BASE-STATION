"use client";

import { useEffect, useMemo, useState } from "react";
import L from "leaflet";
import { CircleMarker, Marker, Polygon, Polyline, Tooltip, useMapEvents } from "react-leaflet";
import { useFixedWingSwarm } from "@/components/swarm/FixedWingSwarmContext";
import { UAV_AGENT_BY_ID } from "@/config/agents";

const AREA_COLOR = "#a78bfa";
/** From this zoom on, every grid waypoint carries its mission sequence number. */
const WP_NUMBER_ZOOM = 18;
const NAV_WAYPOINT = 16;
const FRAME_RELATIVE = 3;

const waypointIcon = (seq: number, color: string) => L.divIcon({
  className: "fw-wp-icon",
  iconSize: [20, 20],
  iconAnchor: [10, 10],
  html: `<span style="--wp-color:${color}">${seq}</span>`,
});

const vertexIcon = (index: number) => L.divIcon({
  className: "fw-area-vertex",
  iconSize: [22, 22],
  iconAnchor: [11, 11],
  html: `<span>${index + 1}</span>`,
});

/** Fixed-wing swarm geofence (drawn with left clicks) and the generated grid per UAV. */
export function FixedWingSurveyLayer() {
  const fw = useFixedWingSwarm();
  const [zoom, setZoom] = useState<number | null>(null);
  const map = useMapEvents({
    click(event) {
      if (!fw.drawing) return;
      fw.addVertex([event.latlng.lat, event.latlng.lng]);
    },
    zoomend(event) { setZoom(event.target.getZoom()); },
  });
  const numbered = (zoom ?? map.getZoom()) >= WP_NUMBER_ZOOM;

  // The grid's flown waypoints with the sequence numbers the autopilot reports (WP x/y).
  const waypoints = useMemo(() => (fw.grid?.routes ?? []).flatMap((route) => {
    const color = UAV_AGENT_BY_ID[route.slot].color;
    return route.mission_items
      .filter((item) => item.command === NAV_WAYPOINT && item.frame === FRAME_RELATIVE)
      .map((item) => ({ slot: route.slot, color, item, icon: waypointIcon(item.seq, color) }));
  }), [fw.grid]);

  useEffect(() => {
    const container = map.getContainer();
    container.classList.toggle("is-fw-drawing", fw.drawing);
    return () => container.classList.remove("is-fw-drawing");
  }, [map, fw.drawing]);

  const editable = !fw.busy;
  return <>
    {fw.vertices.length >= 3 && <Polygon positions={fw.vertices}
      pathOptions={{ color: AREA_COLOR, weight: 2, dashArray: fw.drawing ? "6,6" : undefined, fillOpacity: 0.08 }} />}
    {fw.vertices.length === 2 && <Polyline positions={fw.vertices} pathOptions={{ color: AREA_COLOR, weight: 2, dashArray: "6,6" }} />}
    {fw.vertices.map((vertex, index) => <Marker key={index} position={vertex} draggable={editable}
      icon={vertexIcon(index)}
      eventHandlers={{
        dragend(event) {
          const position = (event.target as L.Marker).getLatLng();
          fw.moveVertex(index, [position.lat, position.lng]);
        },
        contextmenu() { if (editable) fw.removeVertex(index); },
      }}>
      <Tooltip direction="top" offset={[0, -10]}>Titik {index + 1} · seret untuk geser, klik kanan untuk hapus</Tooltip>
    </Marker>)}
    {fw.grid?.routes.map((route) => {
      const color = UAV_AGENT_BY_ID[route.slot].color;
      return <Polyline key={route.slot} positions={route.path}
        pathOptions={{ color, weight: 2.5, opacity: fw.stale ? 0.35 : 0.9, dashArray: fw.stale ? "4,6" : undefined }}>
        <Tooltip sticky>UAV 0{route.slot} · {route.lane_count} lintasan · {route.altitude_m} m{fw.stale ? " · perlu generate ulang" : ""}</Tooltip>
      </Polyline>;
    })}
    {waypoints.map(({ slot, color, item, icon }) => {
      const tooltip = <Tooltip direction="top" offset={[0, numbered ? -10 : -4]}>
        UAV 0{slot} · WP {item.seq} · {item.alt} m<br />{item.lat.toFixed(6)}, {item.lon.toFixed(6)}
      </Tooltip>;
      return numbered
        ? <Marker key={`wp-${slot}-${item.seq}`} position={[item.lat, item.lon]} icon={icon} opacity={fw.stale ? 0.45 : 1}>{tooltip}</Marker>
        : <CircleMarker key={`wp-${slot}-${item.seq}`} center={[item.lat, item.lon]} radius={3.5}
            pathOptions={{ color: "#0e0e0e", weight: 1, fillColor: color, fillOpacity: fw.stale ? 0.45 : 1, opacity: fw.stale ? 0.45 : 1 }}>{tooltip}</CircleMarker>;
    })}
    {fw.grid?.routes.map((route) => <CircleMarker key={`entry-${route.slot}`} center={route.path[0]} radius={6}
      pathOptions={{ color: "#fff", weight: 2, fillColor: UAV_AGENT_BY_ID[route.slot].color, fillOpacity: 1 }}>
      <Tooltip direction="top">Titik masuk UAV 0{route.slot}</Tooltip>
    </CircleMarker>)}
  </>;
}
