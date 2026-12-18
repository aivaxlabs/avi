import { createCipheriv, createECDH, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const CONTEXT = 'OpenCode mobile notifications v2';
const CALLBACK = /^https:\/\/opencode-mobile-release\.web\.app\/v2\/notify\/[A-Za-z0-9_-]{1,2048}$/;
const DEVICE_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const MAX_MESSAGE_BYTES = 2600;

function fingerprint(key) {
  return createHash('sha256').update(key.value).digest('hex');
}

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400, tag: 'InvalidRequestError' });
}

function registration(input, previous, owner) {
  const { deviceID, publicKey, callbackURL, expiresAt, platform, name } = input;
  if (typeof callbackURL !== 'string' || !CALLBACK.test(callbackURL)) {
    invalid('Expected a /v2/notify/ URL on the OpenCode Mobile notification relay.');
  }
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) invalid('Invalid device expiry.');
  if (!['ios', 'android'].includes(platform) || typeof name !== 'string' || name.length > 256) {
    invalid('Invalid device platform or name.');
  }
  if (typeof publicKey !== 'string' || publicKey.length !== 88) invalid('Invalid device public key.');
  const point = Buffer.from(publicKey, 'base64');
  if (point.length !== 65 || point[0] !== 4 || point.toString('base64') !== publicKey) {
    invalid('Invalid device public key.');
  }

  const device = {
    deviceID, callbackURL, expiresAt, platform, name, publicKey,
    owner: fingerprint(owner.key),
    authorizedUntil: owner.expiresAt,
    paused: previous?.paused ?? false,
    level: input.settings?.default ?? previous?.level ?? 'all',
  };
  if (previous?.publicKey === publicKey) {
    return { ...device, serverKey: previous.serverKey, secret: previous.secret };
  }

  const server = createECDH('prime256v1');
  server.generateKeys();
  let shared;
  try {
    shared = server.computeSecret(point);
  } catch {
    invalid('Invalid P-256 point.');
  }
  device.serverKey = server.getPublicKey('base64');
  device.secret = Buffer.from(hkdfSync('sha256', shared, deviceID, CONTEXT, 32)).toString('base64');
  return device;
}

function notification(type, data, directory, title) {
  const sessionID = data.sessionID;
  const message = {
    v: 1,
    time: Date.now(),
    sessionID,
    directory,
    title: (title || 'Avi').slice(0, 120),
  };
  if (type === 'form.created') {
    const { id, fields } = data.form;
    message.id = id;
    message.type = 'form';
    message.attention = true;
    message.body = fields[0].description || fields[0].title;
    message.data = {
      kind: 'question',
      formID: id,
      replySessionID: sessionID,
      fieldCount: fields.length,
      inlineReply: fields.length === 1 || undefined,
      fields: [fields[0]],
    };
  } else if (type === 'permission.asked') {
    message.id = data.id;
    message.type = 'permission';
    message.attention = true;
    message.body = `Needs permission: ${data.action}`;
    message.data = {
      requestID: data.id,
      replySessionID: sessionID,
      action: data.action,
      resources: data.resources,
      save: data.save,
      decisions: ['once', 'always', 'reject'],
      message: data.message,
    };
  } else {
    message.id = sessionID;
    message.type = 'turn';
    message.body = data.error ? 'Avi could not complete the turn.' : 'Avi finished responding.';
    message.data = { outcome: data.error ? 'failed' : 'succeeded', error: data.error };
  }
  message.body = message.body.slice(0, 200);
  if (Buffer.byteLength(JSON.stringify(message)) > MAX_MESSAGE_BYTES) {
    const { requestID, formID, replySessionID, outcome, kind } = message.data;
    message.data = { requestID, formID, replySessionID, outcome, kind, truncated: true };
    delete message.directory;
  }
  return message;
}

export class OpenCodePush {
  constructor(store, activeKeys) {
    this.store = store;
    this.activeKeys = activeKeys;
    this.sent = new Map();
    this.controller = new AbortController();
  }

  stop() {
    this.controller.abort();
    this.controller = new AbortController();
    this.sent.clear();
  }

  save(devices) {
    this.store?.save(devices);
    this.devices = devices;
  }

  activeDevices() {
    this.devices ??= this.store?.load() ?? [];
    if (!this.devices.length) return [];
    const keys = new Set(this.activeKeys().map(fingerprint));
    const now = Date.now();
    const active = this.devices.filter((device) => device.expiresAt > now
      && (!device.authorizedUntil || device.authorizedUntil > now)
      && keys.has(device.owner) && CALLBACK.test(device.callbackURL));
    if (active.length !== this.devices.length) this.save(active);
    return active;
  }

  handle(method, input, owner) {
    if (method === 'info') return { protocol: 1, version: '1.0.0' };
    const devices = this.activeDevices();
    if (method === 'list') {
      return {
        enabled: true,
        devices: devices.filter((device) => device.owner === fingerprint(owner.key))
          .map(({ deviceID, name, platform, paused, expiresAt, level }) => ({
            deviceID, name, platform, paused, expiresAt, settings: { default: level },
          })),
        sessions: [],
      };
    }
    const id = input?.deviceID;
    if (typeof id !== 'string' || !DEVICE_ID.test(id)) invalid('Invalid device ID.');
    const previous = devices.find((device) => device.deviceID === id);
    if (previous && previous.owner !== fingerprint(owner.key)) invalid('Device belongs to another credential.');
    const others = devices.filter((device) => device !== previous);
    if (method === 'remove') {
      if (previous) this.save(others);
      return {};
    }
    if (input.settings !== undefined && !['all', 'attention', 'none'].includes(input.settings?.default)) {
      invalid('Invalid notification level.');
    }
    if (method === 'register') {
      if (others.length >= 32) invalid('Too many devices.');
      const device = registration(input, previous, owner);
      this.save([...others, device]);
      return { publicKey: device.serverKey };
    }
    if (!previous) throw Object.assign(new Error('Device not found.'), { status: 404, tag: 'DeviceNotFoundError' });
    if (input.paused !== undefined && typeof input.paused !== 'boolean') invalid('Invalid pause state.');
    this.save([...others, {
      ...previous,
      paused: input.paused ?? previous.paused,
      level: input.settings?.default ?? previous.level,
    }]);
    return {};
  }

  publish(type, data, directory, title) {
    const sessionID = data.sessionID;
    if (['session.archived', 'session.deleted'].includes(type)) {
      for (const [id, sent] of this.sent) {
        if (sent.sessionID === sessionID) this.clear(id);
      }
      return;
    }
    if (type === 'session.execution.started' || type === 'session.viewed') return this.clear(sessionID);
    if (type === 'permission.replied') return this.clear(data.requestID);
    if (type === 'form.replied' || type === 'form.cancelled') return this.clear(data.id);
    if (!['form.created', 'permission.asked', 'session.execution.succeeded', 'session.execution.failed'].includes(type)) return;

    const active = this.activeDevices();
    if (!active.length) return;
    const message = notification(type, data, directory, title);
    if (this.sent.has(message.id)) return;
    const recipients = active.filter((device) => !device.paused && (device.level === 'all'
      || (device.level === 'attention' && message.attention)));
    if (!recipients.length) return;
    if (this.sent.size >= 2048) this.sent.delete(this.sent.keys().next().value);
    this.sent.set(message.id, {
      sessionID,
      serverKeys: recipients.map((device) => device.serverKey),
    });
    for (const device of recipients) this.deliver(device, message);
  }

  clear(id) {
    const sent = this.sent.get(id);
    if (!sent) return;
    this.sent.delete(id);
    for (const device of this.activeDevices()) {
      if (sent.serverKeys.includes(device.serverKey)) {
        this.deliver(device, { v: 1, type: 'clear', time: Date.now(), ids: [id] });
      }
    }
  }

  async deliver(device, message) {
    const signal = this.controller.signal;
    try {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', Buffer.from(device.secret, 'base64'), nonce);
      cipher.setAAD(Buffer.from(`${CONTEXT}:${device.deviceID}`));
      const text = JSON.stringify(message);
      if (Buffer.byteLength(text) > MAX_MESSAGE_BYTES) throw new Error('Oversized notification.');
      const box = Buffer.concat([nonce, cipher.update(text), cipher.final(), cipher.getAuthTag()]).toString('base64');
      const body = JSON.stringify({ box, silent: message.type === 'clear' || undefined });
      const send = this.store?.fetch ?? fetch;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt) await delay(1000, undefined, { signal });
        if (signal.aborted || !this.activeDevices().includes(device)) return;
        if (message.id && !this.sent.has(message.id)) return;
        const response = await send(device.callbackURL, {
          method: 'POST',
          redirect: 'error',
          headers: { 'content-type': 'application/json' },
          body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        }).catch(() => null);
        await response?.body?.cancel();
        if (response?.ok) return;
        if (response?.status === 404 || response?.status === 410) {
          if (this.devices.includes(device)) this.save(this.devices.filter((item) => item !== device));
          return;
        }
        if (response && response.status < 500) break;
      }
      console.warn('OpenCode Mobile notification delivery failed.');
    } catch {
      if (!signal.aborted) console.warn('OpenCode Mobile notification could not be sent.');
    }
  }
}
