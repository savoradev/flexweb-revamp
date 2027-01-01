// Vercel build entry point (the project's Build Command runs
// `node build-deploy.mjs`). It simply runs the normal Vite build from
// package.json and forwards its exit code, so preview/production
// deployments build exactly like `npm run build` locally.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');

const result = spawnSync(process.execPath, [viteBin, 'build'], {
  cwd: root,
  stdio: 'inherit',
});

if (result.error) {
  console.error('build-deploy: failed to launch vite build:', result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
