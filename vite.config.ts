import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { createCadMcpMiddleware } from './server/mcp-server.mjs';
import { createFilebrowserBroker } from './server/filebrowser-broker.mjs';

/**
 * Serve the CAD MCP endpoint on the same origin as the application:
 * `http://<host>:<port>/mcp`. The browser connects to `/api/mcp/events`, so
 * tool calls are executed by the live scene instead of a second kernel.
 * `MCL_MCP_DISABLED=1` opts out (for deployments that should not expose it).
 */
function cadMcpPlugin() {
  if (process.env.MCL_MCP_DISABLED === '1') return null;
  const attach = (server, logger) => {
    const mcp = createCadMcpMiddleware({
      log: (message) => logger.info(`[mcp] ${message}`, { timestamp: true }),
    });
    server.middlewares.use(mcp.middleware);
    server.httpServer?.once('close', () => {
      void mcp.close();
    });
    logger.info('[mcp] CAD MCP endpoint at /mcp', { timestamp: true });
  };
  return {
    name: 'mcl-cad-mcp',
    configureServer(server) {
      attach(server, server.config.logger);
    },
    configurePreviewServer(server) {
      attach(server, server.config.logger);
    },
  };
}

function filebrowserPlugin() {
  const filebrowserUrl = process.env.MCL_FILEBROWSER_URL?.trim();
  if (!filebrowserUrl) return null;
  const root = process.env.MCL_FILEBROWSER_ROOT?.trim();
  if (!root) {
    throw new Error('MCL_FILEBROWSER_ROOT is required when MCL_FILEBROWSER_URL is set');
  }
  const makeBroker = () =>
    createFilebrowserBroker({
      filebrowserUrl,
      root,
      basePath: process.env.MCL_FILEBROWSER_BASE_PATH || '/fb',
      adminUser: process.env.MCL_FILEBROWSER_ADMIN_USER || 'admin',
      adminPassword: process.env.MCL_FILEBROWSER_ADMIN_PASSWORD || '',
      internalToken: process.env.MCL_FILEBROWSER_INTERNAL_TOKEN || '',
      assistantTarget: process.env.MCL_ASSISTANT_PROXY_TARGET || '',
      assistantToken: process.env.MCL_ASSISTANT_TOKEN || '',
    });
  return {
    name: 'mcl-filebrowser',
    configureServer(server) {
      const broker = makeBroker();
      server.middlewares.use(broker.middleware);
      server.httpServer?.once('close', () => broker.close());
    },
    configurePreviewServer(server) {
      const broker = makeBroker();
      server.middlewares.use(broker.middleware);
      server.httpServer?.once('close', () => broker.close());
    },
  };
}

export default defineConfig({
  base: './',
  // The assistant tab is the only React tree in the application; the plugin is
  // also what makes its lazy JSX chunk work.
  plugins: [react(), cadMcpPlugin(), filebrowserPlugin()].filter(Boolean),
  build: {
    target: 'esnext',
    // The OCCT and SMLib WebAssembly kernels are intentionally single assets.
    chunkSizeWarningLimit: 70000,
  },
  // The SMLib package loads its .wasm through new URL(..., import.meta.url);
  // Vite's dependency pre-bundling would break that lookup in dev.
  optimizeDeps: {
    exclude: ['@classcad/smlibwasm', '@classcad/smlibpy-three'],
  },
  // smlibwasm starts a module worker that waits for its kernel at the top level.
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    allowedHosts: true,
  },
});