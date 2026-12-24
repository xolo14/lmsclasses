import { Outfit, JetBrains_Mono } from "next/font/google";

export const fontSans = Outfit({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-outfit",
  weight: ["400", "500", "600", "700"],
});

export const fontMono = JetBrains_Mono({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-jetbrains",
  // Used for small labels in the portals only — not worth a preload on every page.
  preload: false,
  weight: ["400", "500"],
});
