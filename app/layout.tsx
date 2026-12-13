import type { Metadata, Viewport } from "next";
import { JetBrains_Mono } from "next/font/google";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { Footer } from "@/components/layout/Footer";
import { MotionProvider } from "@/components/layout/MotionProvider";
import { Navigation } from "@/components/layout/Navigation";
import { SiteChrome } from "@/components/layout/SiteChrome";
import { IconSprite } from "@/components/ui/Icons";
import { brand } from "@/lib/site";
import "./globals.css";

// Satoshi (Indian Type Foundry, via Fontshare; ITF Free Font License), self-hosted from public/fonts.
const satoshi = localFont({
  src: [
    { path: "../public/fonts/Satoshi-Variable.woff2", weight: "300 900", style: "normal" },
    { path: "../public/fonts/Satoshi-VariableItalic.woff2", weight: "300 900", style: "italic" },
  ],
  variable: "--font-satoshi",
  display: "swap",
});
const jetbrainsMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains-mono", display: "swap" });

export const metadata: Metadata = {
  title: `${brand.name}: the forward market for inference on Solana`,
  description:
    "CUSP is reserved inference on Solana: bonded providers presell capacity, buyers redeem it through one gateway, and a missed delivery is refunded with a penalty from the bond.",
};

export const viewport: Viewport = {
  themeColor: "#f9f9f9",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${satoshi.variable} ${jetbrainsMono.variable}`}>
      <body>
        <IconSprite />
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
