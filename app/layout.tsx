import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono, Space_Grotesk } from "next/font/google";
import type { ReactNode } from "react";
import { Footer } from "@/components/layout/Footer";
import { MotionProvider } from "@/components/layout/MotionProvider";
import { Navigation } from "@/components/layout/Navigation";
import { SiteChrome } from "@/components/layout/SiteChrome";
import { brand } from "@/lib/site";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  weight: ["500", "700"],
  variable: "--font-space-grotesk",
  display: "swap",
});
const jetbrainsMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains-mono", display: "swap" });

export const metadata: Metadata = {
  title: `${brand.name}: the forward market for inference on Solana`,
  description:
    "CUSP is a forward market for inference: bonded providers presell capacity as tokens, buyers redeem them for inference, and unused claims trade.",
};

export const viewport: Viewport = {
  themeColor: "#f9f9f9",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${spaceGrotesk.variable} ${jetbrainsMono.variable}`}>
      <body>
        <MotionProvider>
          <a className="sr-only" href="#main">
            Skip to content
          </a>
          <SiteChrome>
            <Navigation />
          </SiteChrome>
          <main id="main">{children}</main>
          <SiteChrome>
            <Footer />
          </SiteChrome>
        </MotionProvider>
      </body>
    </html>
  );
}
