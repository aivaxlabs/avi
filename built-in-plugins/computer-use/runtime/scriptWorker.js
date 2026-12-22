import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import variant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';

const module = await newQuickJSWASMModuleFromVariant(variant);
let api = workerData.api;
if (!api) {
  const source = await readFile(new URL('./computer.ts', import.meta.url), 'utf8');
  api = stripTypeScriptTypes(source);
  parentPort.postMessage({ api });
}
const vm = module.newContext();
vm.runtime.setMemoryLimit(16 * 1024 * 1024);
vm.runtime.setMaxStackSize(512 * 1024);
vm.runtime.setInterruptHandler(() => Date.now() >= workerData.deadline);

// 2026-12-20: Only strings cross the guest boundary. Never dump guest objects or
// enter the host from a getter, promise callback or custom serialization method.
let pending;
const request = vm.newFunction('request', message => {
  if (pending) throw new Error('Await each computer operation before starting another.');
  if (!message || vm.typeof(message) !== 'string') throw new Error('Invalid computer request.');
  const data = vm.getString(message);
  if (data.length > 32768) throw new Error('Computer request too large.');
  const deferred = vm.newPromise();
  pending = { data, deferred };
  return deferred.handle;
});
vm.setProp(vm.global, 'request', request);
request.dispose();

async function run() {
  const program = `"use strict";
    ${api}
    const computer = createComputer(request);
    (async function () {
      const stringify = JSON.stringify;
      const result = await (async function () {\n${workerData.code}\n})();
      return stringify(result ?? null);
    })()`;
  const execution = vm.evalCode(program, 'computer.js', { type: 'global' });
  if (execution.error) throw new Error(vm.getString(execution.error));

  for (;;) {
    const jobs = vm.runtime.executePendingJobs(1000);
    if (jobs.error) throw new Error(vm.getString(jobs.error));
    const state = vm.getPromiseState(execution.value);
    if (state.type === 'rejected') throw new Error(vm.getString(state.error));
    if (state.type === 'fulfilled') {
      if (pending) throw new Error('Unawaited computer operation.');
      if (vm.typeof(state.value) !== 'string') throw new Error('Return a JSON value.');
      const output = vm.getString(state.value);
      if (output.length > 131072) throw new Error('Computer result too large.');
      return output;
    }
    if (jobs.value === 1000) continue;
    if (!pending) throw new Error('Computer script is waiting on an unresolved promise.');

    const { data, deferred } = pending;
    const response = once(parentPort, 'message');
    parentPort.postMessage({ request: data });
    const [reply] = await response;
    pending = undefined;
    const value = vm.newString(reply);
    deferred.resolve(value);
    value.dispose();
    deferred.dispose();
  }
}

// This worker and its entire WASM heap are discarded after one invocation.
try {
  parentPort.postMessage({ output: await run() });
} catch (error) {
  parentPort.postMessage({ error: String(error.message || error).slice(0, 1024) });
}
