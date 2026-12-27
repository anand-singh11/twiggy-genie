import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Twiggy Genie: order food by chatting",
  description: "Genie orders food for you through Twiggy's MCP tools, with diet, allergen and spending guardrails enforced in code.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#d63320" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
