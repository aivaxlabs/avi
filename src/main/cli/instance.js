import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const commandTimeout = 30 * 60_000;

function endpoint(id) {
  return process.platform === 'win32' ? `\\\\.\\pipe\\avi-${id}` : join(tmpdir(), `avi-${id}.sock`);
}

// 2026-12-26: Electron's single-instance notification is one-way. The CLI owns
// an ephemeral reply pipe; neither input nor output needs a public API or file.
export async function requestCommandLock(app, command, timeout = commandTimeout) {
  const id = randomUUID();
  const challenge = randomUUID();
  const reply = Promise.withResolvers();
  let accepted = false;
  const pipe = createServer((socket) => {
    socket.setEncoding('utf8');
    socket.setTimeout(5_000, () => {
      if (authenticated) reply.reject(new Error('Avi command timed out. Check state before retrying.'));
      socket.destroy();
    });
    let text = '';
    let authenticated = false;
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk) => {
      text += chunk;
      if (authenticated) return;
      if (text.length > challenge.length || !challenge.startsWith(text) || accepted) return socket.destroy();
      if (text !== challenge) return;
      authenticated = true;
      accepted = true;
      text = '';
      pipe.close();
      socket.setTimeout(timeout);
      socket.write(`${JSON.stringify(command)}\n`);
    });
    socket.on('close', () => {
      if (!authenticated) return;
      try { reply.resolve(JSON.parse(text)); }
      catch { reply.reject(new Error('Avi closed before returning a result. Check state before retrying.')); }
    });
  });
  pipe.listen(endpoint(id));
  await once(pipe, 'listening');
  if (app.requestSingleInstanceLock({ cli: { id, challenge } })) {
    pipe.close();
    return null;
  }
  const timer = setTimeout(() => {
    if (accepted) return;
    pipe.close();
    reply.reject(new Error('The running Avi instance did not accept the command. Restart it with the current version.'));
  }, 15_000);
  return reply.promise.finally(() => clearTimeout(timer));
}

export function answerCommand({ id, challenge }, execute) {
  if (![id, challenge].every((value) => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value))) return;
  const socket = connect(endpoint(id), () => socket.write(challenge));
  socket.on('error', () => socket.destroy());
  socket.setEncoding('utf8');
  socket.setTimeout(15_000, () => socket.destroy());
  let input = '';
  const receive = async (chunk) => {
    input += chunk;
    if (input.length > 8 * 1024 * 1024) return socket.destroy();
    if (!input.endsWith('\n')) return;
    socket.off('data', receive);
    socket.setTimeout(commandTimeout);
    const controller = new AbortController();
    socket.once('close', () => controller.abort());
    try {
      const value = await execute(JSON.parse(input), controller.signal);
      if (!socket.destroyed) socket.end(JSON.stringify({ value }));
    } catch (error) {
      if (!socket.destroyed) socket.end(JSON.stringify({ error: error.message }));
    }
  };
  socket.on('data', receive);
}
