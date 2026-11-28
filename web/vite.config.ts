import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, "..", "");
  const proxyTarget =
    env.AEROLENS_API_PROXY_TARGET || "http://127.0.0.1:8000";

  return {
    server: {
      host: "0.0.0.0",
      port: 5173,
      strictPort: true,
      proxy: {
        "/api": {
          target: proxyTarget,
          changeOrigin: false,
        },
      },
    },
    build: {
      target: "es2022",
    },
  };
});
