import type { Metadata, Viewport } from "next";
import { Archivo, JetBrains_Mono } from "next/font/google";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { Footer } from "@/components/layout/Footer";
import { MotionProvider } from "@/components/layout/MotionProvider";
import { Navigation } from "@/components/layout/Navigation";
import { SiteChrome } from "@/components/layout/SiteChrome";
import { IconSprite } from "@/components/ui/Icons";
import { brand, siteUrl } from "@/lib/site";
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
// Archivo (Omnibus-Type, SIL Open Font License): the extended heavy cut, upright and italic, is the display face of
// the CUSP system.
const archivo = Archivo({
  subsets: ["latin"],
  axes: ["wdth"],
  style: ["normal", "italic"],
  variable: "--font-archivo",
  display: "swap",
});

const siteTitle = `${brand.name}: ${brand.tagline.toLowerCase()}`;

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: siteTitle,
  description: brand.metaDescription,
  openGraph: { type: "website", siteName: brand.name, title: siteTitle, description: brand.metaDescription },
  twitter: { card: "summary_large_image", title: siteTitle, description: brand.metaDescription },
};

export const viewport: Viewport = {
  themeColor: "#f5f3ef",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${satoshi.variable} ${jetbrainsMono.variable} ${archivo.variable}`}>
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
