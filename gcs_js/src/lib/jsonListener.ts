/**
 * Keeps a fixed-wing's JSON port open on the backend so SENDER2 waypoint triggers
 * are received and ACKed even when no video panel is open. Returns an error message,
 * or null on success.
 */
export async function setJsonListener(
  apiBase: string,
  slot: number,
  jsonPort: string,
): Promise<string | null> {
  const parsed = Number.parseInt(jsonPort.trim(), 10);
  const port = Number.isInteger(parsed) && parsed >= 1 && parsed <= 65_535 ? parsed : null;
  try {
    const response = await fetch(`${apiBase}/api/telemetry/json-listener`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slot, port }),
    });
    if (response.ok) return null;
    const body = await response.json().catch(() => null);
    return typeof body?.detail === "string" ? body.detail : `HTTP ${response.status}`;
  } catch {
    return "backend unreachable";
  }
}
