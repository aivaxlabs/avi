import { spawn } from 'node:child_process';

delete process.env.ELECTRON_RUN_AS_NODE;
const child = spawn(process.execPath, process.argv.slice(2), { stdio: 'pipe', windowsHide: true });
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
child.stdin.on('error', (error) => {
  if (error.code !== 'EPIPE') console.error(error.message);
});
process.stdin.pipe(child.stdin);
child.on('error', (error) => {
  console.error(error.message);
  process.exit(1);
});
child.once('close', (code) => {
  process.stdin.unpipe(child.stdin);
  process.stdin.pause();
  process.exitCode = code ?? 1;
});
