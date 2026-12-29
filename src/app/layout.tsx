import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { THEME_BOOT_SCRIPT } from "@/lib/theme";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Reflect",
  description: "Go deeper than a mood log — work through what actually happened before you act on it.",
  icons: { icon: "/logo.svg", apple: "/apple-touch-icon.png" },
  // Reflect is installable: the journal belongs on the user's home screen,
  // where it opens like an app and works without a connection. The manifest
  // is what makes the browser offer that at all.
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "Reflect",
    // The app's own background colour, so the iOS status bar does not sit
    // on a white strip above a dark UI.
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f4f6" },
    { media: "(prefers-color-scheme: dark)", color: "#0e1117" },
  ],
  width: "device-width",
  initialScale: 1,
  // The app is a single scrolling column; zooming is never disabled, but the
  // maximum scale is left alone so a user's own accessibility setting wins.
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        {/* Sets data-theme before first paint so a dark-theme reader never
            sees a white flash. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">
        <a href="#main-content" className="skip-link">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
