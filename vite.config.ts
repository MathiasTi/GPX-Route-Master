import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const resolveViteBuildMeta = () => {
  const runGit = (args: string[]): string => {
    try {
      return execFileSync('git', ['-c', `safe.directory=${__dirname}`, ...args], {
        cwd: __dirname,
        timeout: 1500,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
    } catch {
      return '';
    }
  };

  let appVersion = '2.11.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim()) {
      appVersion = pkg.version.trim();
    }
  } catch {
    // ignore fallback
  }

  const pick = (val?: string) => {
    const t = (val || '').trim();
    return t && t.toLowerCase() !== 'unknown' ? t : '';
  };

  const buildNumber = pick(process.env.APP_BUILD_NUMBER) || runGit(['rev-list', '--count', 'HEAD']);
  const buildCommit = pick(process.env.APP_GIT_COMMIT) || runGit(['rev-parse', '--short', 'HEAD']);
  const buildTimeIso = pick(process.env.APP_BUILD_TIME) || new Date().toISOString();
  const buildDateFormatted = new Date(buildTimeIso).toLocaleString('de-DE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });

  return { appVersion, buildNumber, buildCommit, buildTimeIso, buildDateFormatted };
};

export default defineConfig(({ mode, command }) => {
    const env = loadEnv(mode, '.', '');
    const rawAppUrl = process.env.APP_URL || env.APP_URL || '';
    const safeBuildAppUrl = command === 'build' && rawAppUrl.includes('ais-dev-') ? '' : rawAppUrl;
    const buildMeta = resolveViteBuildMeta();

    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
        hmr: false,
      },
      plugins: [
        react(), 
        tailwindcss(),
        {
          name: 'html-transform-origin',
          transformIndexHtml(html, ctx: any) {
            // Only inject during live dev server HTTP requests, never statically during vite build
            if (!ctx?.req) {
              return html;
            }
            const rawHost = String(ctx.req?.headers?.['x-forwarded-host'] || ctx.req?.headers?.host || '').split(',')[0].trim();
            const safeHost = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(rawHost) ? rawHost : '';
            const rawProto = String(ctx.req?.headers?.['x-forwarded-proto'] || (ctx.req?.socket?.encrypted ? 'https' : 'http')).split(',')[0].trim().toLowerCase();
            const safeProto = rawProto === 'https' ? 'https' : 'http';
            const origin = safeHost && !safeHost.includes('0.0.0.0') && !safeHost.includes('localhost')
              ? `${safeProto}://${safeHost}`
              : (process.env.APP_URL || env.APP_URL || '');
            if (origin && !origin.includes('google.com') && !origin.includes('ai.studio') && !origin.includes('usercontent.com')) {
              const serializedOrigin = JSON.stringify(origin).replace(/</g, '\\u003c');
              return html.replace(
                '<head>',
                `<head>\n    <script>window.__APP_ORIGIN__ = ${serializedOrigin};</script>`
              );
            }
            return html;
          }
        }
      ],
      esbuild: {
        target: 'esnext'
      },
      build: {
        target: 'esnext',
        rollupOptions: {
          output: {
            manualChunks(id) {
              if (!id.includes('node_modules')) return;
              if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) return 'vendor-react';
              if (id.includes('/lucide-react/')) return 'vendor-icons';
              if (id.includes('/@dnd-kit/')) return 'vendor-dnd';
              if (id.includes('/fit-decoder/') || id.includes('/fflate/')) return 'vendor-fit';
              if (id.includes('/three/') || id.includes('three-stdlib')) return 'vendor-three';
              if (id.includes('/maplibre-gl/') || id.includes('/@vis.gl/react-maplibre/')) return 'vendor-maplibre';
              if (id.includes('/leaflet/') || id.includes('/react-leaflet/')) return 'vendor-leaflet';
              if (id.includes('/recharts/') || id.includes('/d3-') || id.includes('/victory-vendor/')) return 'vendor-charts';
              if (id.includes('/motion/') || id.includes('/framer-motion/')) return 'vendor-motion';
            }
          }
        }
      },
      optimizeDeps: {
        esbuildOptions: {
          target: 'esnext'
        }
      },
      define: {
        '__APP_URL__': JSON.stringify(safeBuildAppUrl),
        'process.env.APP_URL': JSON.stringify(safeBuildAppUrl),
        'process.env.VITE_APP_VERSION': JSON.stringify(buildMeta.appVersion),
        'process.env.VITE_BUILD_NUMBER': JSON.stringify(buildMeta.buildNumber),
        'process.env.VITE_BUILD_COMMIT': JSON.stringify(buildMeta.buildCommit),
        'process.env.VITE_BUILD_DATE': JSON.stringify(buildMeta.buildDateFormatted)
      },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        },
        dedupe: ['react', 'react-dom']
      }
    };
});
