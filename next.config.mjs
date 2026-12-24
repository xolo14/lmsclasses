import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const projectRoot = path.resolve(__dirname);

/**
 * Hostinger hbuilds often has a leftover package-lock.json in the domain root
 * above the Git checkout. Next then treats the wrong folder as workspace root
 * and `@/` imports fail. Pin tracing + webpack alias to this config's directory.
 */
console.log(`[next.config] projectRoot=${projectRoot}`);

/** Optional — missing on Hostinger when npm omits devDependencies. */
let withBundleAnalyzer = (config) => config;
try {
  withBundleAnalyzer = require("@next/bundle-analyzer")({
    enabled: process.env.ANALYZE === "true",
  });
} catch {
  if (process.env.ANALYZE === "true") {
    console.warn(
      "[next.config] @next/bundle-analyzer not installed — continuing without ANALYZE"
    );
  }
}

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(self), geolocation=(), payment=(self), display-capture=(self)",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=31536000; includeSubDomains; preload",
  },
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "form-action 'self'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://checkout.razorpay.com https://www.googletagmanager.com https://www.google-analytics.com https://googleads.g.doubleclick.net https://www.googleadservices.com",
      // storage.googleapis.com: browser-direct (resumable) recorded-class video uploads to GCS.
      "connect-src 'self' https://api.razorpay.com https://lumberjack.razorpay.com https://www.google-analytics.com https://www.googletagmanager.com https://*.google-analytics.com https://storage.googleapis.com https://www.google.com https://googleads.g.doubleclick.net https://ad.doubleclick.net https://www.googleadservices.com",
      // Google OAuth consent + Calendar deep links open as top-level navigations (no frames needed).
      "frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://www.youtube-nocookie.com https://www.youtube.com https://player.vimeo.com https://drive.google.com https://td.doubleclick.net https://www.googletagmanager.com",
      "media-src 'self' https: blob:",
      "upgrade-insecure-requests",
    ].join("; "),
  },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Required for Hostinger: runtime app root syncs from output and expects a server.js.
  // Standalone emits .next/standalone/server.js; postbuild adds .next/server.js launcher.
  output: "standalone",
  // Prevent Hostinger parent lockfiles from shifting the workspace root.
  outputFileTracingRoot: projectRoot,
  serverExternalPackages: ["pdfkit", "googleapis", "google-auth-library"],
  poweredByHeader: false,
  compress: true,
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  webpack: (config, { dev, isServer }) => {
    const alias = { "@": projectRoot };
    if (!dev && !isServer) {
      // Next's dev overlay (~217 kB gzipped) was being bundled into the shared production
      // client chunk even though nothing runs it there. Swap it for an empty module.
      alias["next/dist/compiled/next-devtools"] = false;
    }
    if (config.resolve.alias instanceof Map) {
      for (const [key, value] of Object.entries(alias)) {
        config.resolve.alias.set(key, value);
      }
    } else {
      config.resolve.alias = {
        ...config.resolve.alias,
        ...alias,
      };
    }
    return config;
  },
  turbopack: {
    resolveAlias: {
      "@": projectRoot,
    },
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "img.youtube.com" },
      { protocol: "https", hostname: "i.ytimg.com" },
      { protocol: "https", hostname: "lmsclasses.com" },
      { protocol: "https", hostname: "www.lmsclasses.com" },
    ],
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 60 * 60 * 24,
  },
  experimental: {
    middlewareClientMaxBodySize: "62mb",
    serverActions: {
      bodySizeLimit: "62mb",
    },
    optimizePackageImports: [
      "lucide-react",
      "recharts",
      "@tanstack/react-table",
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
      "@radix-ui/react-select",
    ],
  },
  async redirects() {
    return [
      { source: "/favicon.ico", destination: "/favicon.png", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        source: "/favicon.png",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/apple-icon.png",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/lms-logo.jpg",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/site.webmanifest",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/login",
        headers: [
          { key: "Cache-Control", value: "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0" },
          { key: "CDN-Cache-Control", value: "no-store" },
          { key: "Pragma", value: "no-cache" },
          { key: "Expires", value: "0" },
        ],
      },
      {
        source: "/hr/login",
        headers: [
          { key: "Cache-Control", value: "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0" },
          { key: "CDN-Cache-Control", value: "no-store" },
          { key: "Pragma", value: "no-cache" },
          { key: "Expires", value: "0" },
        ],
      },
      {
        source: "/hr/register",
        headers: [
          { key: "Cache-Control", value: "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0" },
          { key: "CDN-Cache-Control", value: "no-store" },
          { key: "Pragma", value: "no-cache" },
          { key: "Expires", value: "0" },
        ],
      },
    ];
  },
};

export default withBundleAnalyzer(nextConfig);
