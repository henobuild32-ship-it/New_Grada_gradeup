import {appUrl as getGradeUpUrl} from '@/lib/app-url';
import type { Metadata, Viewport } from "next";
import { ThemeProvider } from "@/components/gradeup/theme-provider";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as SonnerToaster } from "@/components/ui/sonner";
import PWAUpdateManager from "@/components/gradeup/pwa-update-manager";
import OfflineSyncManager from "@/components/gradeup/offline-sync-manager";
import ServiceWorkerRegistration from "@/components/gradeup/service-worker-registration";

// Local fallback variables to guarantee 100% offline build capability without network dependencies
const geistSans = {
  variable: "--font-geist-sans",
};

const geistMono = {
  variable: "--font-geist-mono",
};

export const viewport: Viewport = {
  themeColor: "#3b82f6",
  width: "device-width",
  initialScale: 1,
  // Garder le zoom accessible ; les champs en 16 px évitent déjà le zoom iOS automatique.
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "GradeUp – Plateforme Scolaire Intelligente",
  description: "GradeUp est une plateforme intelligente pour gérer votre école, suivre les performances, gérer les paiements et utiliser l'IA Gradie.",
  keywords: ["GradeUp", "école", "school management", "Axion Labs Technologies"],
  metadataBase: new URL(getGradeUpUrl()),
  openGraph: {
    type: 'website',
    locale: 'fr_FR',
    title: 'GradeUp – Plateforme Scolaire Intelligente',
    description: 'Gestion scolaire, notes, présences et bulletins dans une seule application.',
    siteName: 'GradeUp',
    images: [{ url: '/logo-gradeup-full.png', width: 552, height: 555, alt: 'Logo GradeUp' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'GradeUp – Plateforme Scolaire Intelligente',
    description: 'Gestion scolaire, notes, présences et bulletins.',
    images: ['/logo-gradeup-full.png'],
  },
  authors: [{ name: "Axion Labs Technologies" }],
  icons: {
    icon: [
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon.png", sizes: "64x64", type: "image/png" },
      { url: "/logo-gradeup-mark.png", type: "image/png", sizes: "440x440" },
    ],
    apple: "/icon-192x192.png",
  },
  manifest: "/manifest.webmanifest",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="fr" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-background text-foreground`}
      >
        <ThemeProvider>
          {children}
          <PWAUpdateManager />
          <OfflineSyncManager />
          <ServiceWorkerRegistration />
          <Toaster />
          <SonnerToaster />
        </ThemeProvider>
      </body>
    </html>
  );
}
