import { app, ipcMain, protocol } from 'electron';
import { mkdirSync } from 'node:fs';
import { answerCommand, requestCommandLock } from './cli/instance.js';
import { startup } from './cli/options.js';
import { registerFatalErrorHandlers } from './fatal-errors.js';
import { activeProfile, profilePaths } from './profiles.js';
import { rotateTraceLog, traceError, traceFatal } from './trace-log.js';

export function reportFatal(event, error, details = {}) {
  console.error(`${event}:`, error);
  traceFatal(event, {
    ...details,
    error: error instanceof Error ? (error.stack || error.message) : String(error),
  });
}

registerFatalErrorHandlers({ app, ipcMain, traceError, traceFatal });
protocol.registerSchemesAsPrivileged([{
  scheme: 'avi-attachment',
  privileges: {
    secure: true,
    standard: true,
    stream: true,
    supportFetchAPI: true,
  },
}]);

if (!activeProfile.isDefault) {
  mkdirSync(profilePaths().userData, { recursive: true });
  app.setPath('userData', profilePaths().userData);
  if (process.platform === 'win32') app.setAppUserModelId(`net.aivax.avi.profile.${activeProfile.id}`);
}

function finish({ value, error }) {
  const output = !startup.json && startup.command?.group === 'quickchat' && typeof value === 'string'
    ? value : JSON.stringify(value ?? null, null, startup.json ? 0 : 2);
  const stream = error ? process.stderr : process.stdout;
  stream.write(error ? `avi: ${error}\n` : `${output}\n`, () => {
    if (error) app.once('will-quit', () => app.exit(1));
    app.quit();
  });
}

async function start() {
  if (startup.command) {
    const reply = await requestCommandLock(app, startup.command);
    if (reply) return finish(reply);
  } else if ((app.isPackaged || !process.argv.includes('--skip-single-instance')) && !app.requestSingleInstanceLock()) {
    if (startup.serviceOptions) {
      throw new Error('This profile is already running. Restart it to apply launch options.');
    }
    return app.quit();
  }

  const ready = Promise.withResolvers();
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    if (data?.cli) {
      answerCommand(data.cli, async (command, signal) => {
        if (startup.command) throw new Error('Another standalone command is running. Try again when it finishes.');
        return (await ready.promise).executeCommand(command, signal);
      });
    } else if (!startup.headless) {
      void ready.promise.then((runtime) => runtime.showMainWindow());
    }
  });
  if (!startup.command) await rotateTraceLog();
  await app.whenReady();
  const runtime = await import('./runtime.js');
  ready.resolve(runtime);
  if (startup.command) return finish({ value: await runtime.executeCommand(startup.command) });
  if (startup.headless) {
    process.once('SIGINT', () => app.quit());
    process.once('SIGTERM', () => app.quit());
  }
}

start().catch((error) => {
  if (!startup.command && !startup.headless) reportFatal('app.failed-to-start', error, { operation: 'startup' });
  finish({ error: error.message });
});
