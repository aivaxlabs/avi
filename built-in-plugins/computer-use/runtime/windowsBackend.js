import { fileURLToPath } from 'node:url';

// 2026-12-20: A COM provider can block indefinitely. A utility process can be
// stopped even when the provider cannot return to the JS event loop.
export class WindowsBackend {
  child;
  failure;
  pending;

  async capabilities(signal) {
    if (!this.child && !this.failure) {
      try {
        const { utilityProcess } = await import('electron');
        signal.throwIfAborted();
        const path = fileURLToPath(new URL('./windowsHost.cjs', import.meta.url));
        const child = utilityProcess.fork(path, [], { serviceName: 'Avi Computer Use', stdio: 'ignore' });
        this.child = child;
        child.once('exit', () => this.close('Windows automation process exited.'));
        child.once('error', () => this.close('Windows automation failed to start.'));
        child.on('message', reply => {
          if (reply.error) this.pending?.reject(new Error(reply.error));
          else this.pending?.resolve(reply.value);
        });
        this.features = await this.call('capabilities');
      } catch {
        this.close('Windows addon unavailable. Use monitor actions instead.');
        signal.throwIfAborted();
      }
    }
    if (this.failure) return { accessibility: false, windowCapture: false, reason: this.failure };
    return this.features;
  }

  async call(...args) {
    if (!this.child || this.pending) throw new Error(this.failure || 'Windows backend unavailable.');
    const pending = Promise.withResolvers();
    this.pending = pending;
    const timeout = setTimeout(() => this.close('Windows operation timed out. Inspect state before retrying.'), 5000);
    try {
      this.child.postMessage(args);
      return await pending.promise;
    } finally {
      clearTimeout(timeout);
      this.pending = undefined;
    }
  }

  close(reason = 'Windows session ended.') {
    this.failure ??= reason;
    this.pending?.reject(new Error(this.failure));
    const child = this.child;
    this.child = undefined;
    child?.kill();
  }
}
