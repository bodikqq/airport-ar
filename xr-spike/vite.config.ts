import { networkInterfaces } from 'node:os';
import { iwsdkDev } from '@iwsdk/vite-plugin-dev';
import { defineConfig } from 'vite';

function localCertificateNames(): string[] {
  const names = new Set(['localhost', '127.0.0.1', '::1']);
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (!address.internal && address.family === 'IPv4') {
        names.add(address.address);
      }
    }
  }
  return [...names];
}

export default defineConfig({
  plugins: [
    iwsdkDev({
      // Emulator options live in iwsdk.config.json. IWER activates only on
      // localhost and skips OculusBrowser, so the Network URL uses native WebXR.
      https: {
        certDir: '.iwsdk/https',
        name: 'AeroLens XR Spike',
        domains: localCertificateNames(),
      },
    }),
  ],
  server: {
    host: '0.0.0.0',
    port: 8081,
    strictPort: true,
    open: false,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    target: 'esnext',
  },
  esbuild: { target: 'esnext' },
  resolve: {
    dedupe: [
      'three',
      '@pmndrs/uikit',
      '@pmndrs/uikit-horizon',
      '@pmndrs/uikit-lucide',
    ],
  },
  optimizeDeps: {
    exclude: ['@babylonjs/havok'],
    include: [
      'three',
      '@pmndrs/uikit',
      '@pmndrs/uikit-horizon',
      '@pmndrs/uikit-lucide',
      '@drawcall/uikitml',
    ],
    esbuildOptions: { target: 'esnext' },
  },
  publicDir: 'public',
  base: './',
});
