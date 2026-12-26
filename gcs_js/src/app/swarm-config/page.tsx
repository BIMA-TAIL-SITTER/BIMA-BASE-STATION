import type { Metadata } from "next";
import { SwarmConfigManager } from "@/components/swarm/SwarmConfigManager";

export const metadata: Metadata = {
  title: "Swarm Config | BIMA Base Station",
  description: "One-time copter and fixed-wing swarm parameters.",
};

export default function SwarmConfigPage() {
  return (
    <main className="operations-page">
      <SwarmConfigManager />
    </main>
  );
}
