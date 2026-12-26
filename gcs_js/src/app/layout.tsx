import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import TopBar from "@/components/header/TopBar";
import EditConnectionModal from "@/components/modal/EditConnectionModal";
import { GCSProvider } from "@/hooks/useGCSStore";
import { ReplayProvider } from "@/hooks/useReplay";
import { SwarmMissionProvider } from "@/components/swarm/SwarmMissionContext";
import { FixedWingSwarmProvider } from "@/components/swarm/FixedWingSwarmContext";
import "./globals.css";
import "./swarm-mission.css";
import "./swarm-dock.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-sans-next",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono-next",
});

export const metadata: Metadata = {
  title: "BIMA Ground Control Station",
  description: "Web-based UAV Ground Station with real-time video and telemetry",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body>
        <GCSProvider>
          <ReplayProvider>
            {/* Swarm state lives above the routes so the dashboard and /swarm-config share it. */}
            <SwarmMissionProvider>
              <FixedWingSwarmProvider>
                <TopBar />
                {children}
                <EditConnectionModal />
              </FixedWingSwarmProvider>
            </SwarmMissionProvider>
          </ReplayProvider>
        </GCSProvider>
      </body>
    </html>
  );
}
