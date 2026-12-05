// Bundles the extension into dist/extension.cjs. VS Code loads extensions as CommonJS.
// Also copies the interrupt bridge, which runs inside the user's e2e process, not in the bundle.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';

mkdirSync('dist/panel', { recursive: true });
copyFileSync('src/runner/interrupt-bridge.mjs', 'dist/interrupt-bridge.mjs');
// Settings panel client: plain files loaded by the webview (strict CSP, no inline code).
copyFileSync('src/panel/webview/panel.js', 'dist/panel/panel.js');
copyFileSync('src/panel/webview/panel.css', 'dist/panel/panel.css');
// Document views (report, comparison, insights, trace): same rules.
mkdirSync('dist/views', { recursive: true });
copyFileSync('src/views/webview/doc.js', 'dist/views/doc.js');
copyFileSync('src/views/webview/doc.css', 'dist/views/doc.css');

const watch = process.argv.includes('--watch');

const options = {
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  sourcemap: true,
  logLevel: 'info',
};

// Agent MCP server (ADR 0002): a separate ESM bundle the extension never loads; agents start it with
// `node dist/mcp.mjs`. ESM so it finds interrupt-bridge.mjs next to itself via import.meta.url.
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const mcpOptions = {
  entryPoints: ['src/mcp/main.ts'],
  outfile: 'dist/mcp.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  define: { MCP_VERSION: JSON.stringify(version) },
  sourcemap: true,
  metafile: true,
  logLevel: 'info',
};

if (watch) {
  const { context } = await import('esbuild');
  const ctx = await context(options);
  await ctx.watch();
} else {
  await build(options);
  const mcp = await build(mcpOptions);
  // ADR 0002: the official SDK made this 1.4 MB, so the protocol is hand-written; keep an eye on it.
  const bundle = mcp.metafile.outputs['dist/mcp.mjs'];
  console.log(`mcp bundle: ${(bundle.bytes / 1024).toFixed(1)} KB`);
}
