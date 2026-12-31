import type { MetadataRoute } from "next"

/** Start at the session check, even when installed from a detail or sign-in page. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Just Dashboard",
    short_name: "Dashboard",
    description: "Self-hosted server management",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#000000",
    theme_color: "#000000",
    icons: [192, 512].map((size) => ({
      src: `/brand-logo/just-tile-${size}.png`,
      sizes: `${size}x${size}`,
      type: "image/png",
    })),
  }
}
