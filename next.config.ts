import type { NextConfig } from "next";
import withSerwistInit from "@serwist/next";
import { readFileSync } from "node:fs";

const withSerwist = withSerwistInit({
  swSrc: "src/app/sw.ts",
  swDest: "public/sw.js",
  disable: process.env.NODE_ENV === "development",
});

// Version lisible du paquet (fallback : 0.3.1).
const packageVersion = (() => {
  try {
    const pkg = JSON.parse(readFileSync("./package.json", "utf8")) as { version?: string };
    return pkg.version || "0.3.1";
  } catch {
    return "0.3.1";
  }
})();

// Identifiant unique de ce build : rend chaque déploiement détectable côté
// client (compare de versions, notifications de mise à jour de la PWA).
const buildVersion = process.env.NEXT_PUBLIC_BUILD_VERSION ||
  (process.env.NODE_ENV === "production" ? `build-${Date.now()}` : `dev-${packageVersion}`);
const buildLabel =
  process.env.NEXT_PUBLIC_BUILD_VERSION_LABEL ||
  `v${packageVersion} · ${new Date().toISOString().slice(0, 10)}`;

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ['onnxruntime-web', 'tesseract.js', 'pdf-parse', '@napi-rs/canvas', 'pdfjs-dist'],
  outputFileTracingIncludes: {
    '/api/auth/forgot': ['./public/logo-gradeup-mark.png'],
    '/api/{cahier,ai}/{ocr,upload}': [
      './models/ppocr/**',
      './node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs',
      './node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm',
      './node_modules/@napi-rs/canvas/*.js',
      './node_modules/@napi-rs/canvas-*/**/*.node',
      './node_modules/pdf-parse/dist/worker/**/*',
      './node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
      './node_modules/@tesseract.js-data/*/4.0.0_best_int/*.traineddata.gz',
      './node_modules/tesseract.js/src/**/*',
      './node_modules/tesseract.js-core/*-lstm.js',
      './node_modules/tesseract.js-core/*-lstm.wasm',
      './node_modules/wasm-feature-detect/package.json',
      './node_modules/wasm-feature-detect/dist/cjs/**/*',
      './node_modules/bmp-js/package.json',
      './node_modules/bmp-js/index.js',
      './node_modules/bmp-js/lib/**/*.js',
    ],
  },
  async redirects(){
    return [{
      source:'/:path*', has:[{type:'host' as const,value:'gradeup-trho\\.vercel\\.app'}],
      destination:'https://gradeupcom.vercel.app/:path*', permanent:false,
    }];
  },
  reactStrictMode: false,
  // Next.js dev resources (HMR) need the concrete local hosts used by the app.
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  env: {
    NEXT_PUBLIC_BUILD_VERSION: buildVersion,
    NEXT_PUBLIC_BUILD_VERSION_LABEL: buildLabel,
  },
  images: {
    // Le logo de marque est un SVG local (1 Ko) : on l'autorise explicitement
    // pour le passer par l'optimiseur d'images Next.
    dangerouslyAllowSVG: true,
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
    formats: ["image/avif", "image/webp"],
    deviceSizes: [640, 750, 828, 1080, 1200, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 192],
  },
  experimental: {
    optimizePackageImports: ["lucide-react", "recharts", "date-fns", "sonner"],
  },
  turbopack: {},
};

export default withSerwist(nextConfig);
