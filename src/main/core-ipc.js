import { readSync, writeSync } from 'node:fs';
import { createInterface } from 'node:readline';

function describeError(error) {
  return {
    name: error?.name ?? 'Error',
    message: error?.message ?? String(error),
    code: error?.code,
    status: error?.status,
  };
}

function readExactly(size) {
  const data = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < size) {
    const count = readSync(0, data, offset, size - offset, null);
    if (!count) throw new Error('Desktop pipe closed.');
    offset += count;
  }
  return data;
}

// 2026-12-12: Only the Bun child waits synchronously, for native operations with
// synchronous contracts. Its stdin is reserved for these length-prefixed replies.
export function callDesktopSync(method, payload) {
  const request = Buffer.from(`${JSON.stringify({ method, payload, sync: true })}\n`);
  let offset = 0;
  while (offset < request.length) offset += writeSync(4, request, offset, request.length - offset);
  const size = readExactly(4).readUInt32BE();
  const { value, error } = JSON.parse(readExactly(size).toString('utf8'));
  if (error) throw Object.assign(new Error(error.message), error);
  return value;
}

export function connectPeer(endpoint, handlers) {
  const pending = new Map();
  let sequence = 0;
  let closed = false;
  function close(error = new Error('Avi IPC disconnected.')) {
    closed = true;
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  }
  endpoint.once('disconnect', () => close());
  endpoint.once('error', close);
  endpoint.stdin?.on('error', close);

  function send(message) {
    if (closed || !endpoint.connected) throw new Error('Avi IPC unavailable.');
    endpoint.send(message, (error) => {
      if (error) close(error);
    });
  }

  if (endpoint.stdio?.[4]) {
    const requests = createInterface({ input: endpoint.stdio[4] });
    requests.on('line', (line) => receive(JSON.parse(line)));
    requests.on('error', close);
  }
  endpoint.on('message', receive);
  async function receive({ id, method, payload, sync, value, error }) {
    if (!method) {
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (request.method === 'shutdown' && endpoint !== process && endpoint.connected) endpoint.disconnect();
      if (error) request.reject(Object.assign(new Error(error.message), error));
      else request.resolve(value);
      return;
    }
    let response;
    try {
      if (!Object.hasOwn(handlers, method)) throw new Error(`Unknown IPC method: ${method}`);
      response = { id, value: await handlers[method](payload) };
    } catch (cause) {
      response = { id, error: describeError(cause) };
    }
    if (closed) return;
    if (sync && endpoint !== process) {
      const body = Buffer.from(JSON.stringify(response));
      const header = Buffer.alloc(4);
      header.writeUInt32BE(body.length);
      endpoint.stdin.write(header);
      endpoint.stdin.write(body);
    } else if (id) {
      try {
        send(response);
      } catch (cause) {
        if (endpoint.connected) send({ id, error: describeError(cause) });
      }
    } else if (response.error) {
      console.error(`Avi event ${method} failed:`, response.error.message);
    }
  }

  return {
    call(method, payload) {
      const id = ++sequence;
      const request = Promise.withResolvers();
      pending.set(id, { ...request, method });
      try {
        send({ id, method, payload });
      } catch (error) {
        pending.delete(id);
        request.reject(error);
      }
      return request.promise;
    },
    notify(method, payload) {
      if (!closed && endpoint.connected) send({ method, payload });
    },
  };
}
