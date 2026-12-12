import { randomUUID } from 'node:crypto';
import { normalizeShortcut } from '../shared/keyboard-shortcuts.js';
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import extractZip from 'extract-zip';
import semver from 'semver';
import { normalizeMcpServer } from './mcp-config.js';
import { MIN_PLUGIN_API_VERSION, pluginApi, PLUGIN_API_VERSION } from './plugin-api.js';
import { normalizeProviderHarness } from './provider-api.js';
import {
  PLUGIN_CAPABILITIES,
  PluginRuntime,
  assertPluginSerializable,
  clonePluginValue,
  validatePluginSchema,
} from './plugin-runtime.js';

const CONTRIBUTION_TYPES = Object.freeze([
  'context',
  'mcps',
  'tools',
  'auxiliaryPanels',
  'shortcuts',
  'themes',
  'stylesheets',
  'personalities',
  'providers',
]);
const ID_PATTERN = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i;
const DEFINITION_FIELDS = new Set([
  'apiVersion',
  'minApiVersion',
  'id',
  'name',
  'version',
  'description',
  'capabilities',
  'activate',
  'deactivate',
  'contributions',
  'settings',
  'requiresRestart',
]);
const CONTRIBUTION_FIELDS = Object.freeze({
  context: new Set(['path', 'content']),
  mcps: new Set(['id', 'name', 'config']),
  tools: new Set(['name', 'description', 'inputSchema', 'forcedTruncationLength', 'execute']),
  auxiliaryPanels: new Set(['id', 'title', 'load', 'invokeAction']),
  shortcuts: new Set(['id', 'title', 'pattern', 'supportsGlobal', 'global', 'execute']),
  stylesheets: new Set(['id', 'css']),
  themes: new Set(['id', 'name', 'tagline', 'css', 'emptyChatBackground']),
  personalities: new Set(['id', 'name', 'description', 'instructions']),
  providers: new Set([
    'descriptor',
    'createBody',
    'request',
    'eventsFrom',
    'getContributions',
    'getState',
    'invokeAction',
    'refresh',
    'remove',
    'releaseSession',
  ]),
});
const HANDLER_KEYS = Object.freeze({
  context: new Set(),
  mcps: new Set(),
  tools: new Set(['execute']),
  auxiliaryPanels: new Set(['load', 'invokeAction']),
  shortcuts: new Set(['execute']),
  themes: new Set(),
  stylesheets: new Set(),
  personalities: new Set(),
  providers: new Set(['createBody', 'request', 'eventsFrom', 'getContributions', 'getState', 'invokeAction', 'refresh', 'remove', 'releaseSession']),
});
const EMPTY_CONTRIBUTIONS = Object.freeze(Object.fromEntries(
  CONTRIBUTION_TYPES.map((type) => [type, Object.freeze([])]),
));
const ENTRYPOINT = 'plugin.js';
const DISABLED_ENTRYPOINT = 'plugin.js.disabled';
const MANIFEST = '.avi-plugin.json';
const MAX_ZIP_ENTRIES = 1_000;
const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const RENDERER_CONTRIBUTION_TYPES = Object.freeze(['themes', 'stylesheets', 'personalities', 'auxiliaryPanels', 'providers']);
const RENDERER_CAPABILITIES = Object.freeze(['panels.register', 'providers.types.register']);

export class PluginManager {
  constructor({
    pluginsDir,
    legacyPluginsDirs = [],
    builtInPluginsDir,
    getBuiltInPluginState,
    setBuiltInPluginState,
    reservedIds = {},
    reservedToolNames = [],
    loadDefinition,
    loadTimeoutMs = 10_000,
  }) {
    if (!pluginsDir) throw new Error('Plugin directory is required.');
    if (!Number.isFinite(loadTimeoutMs) || loadTimeoutMs <= 0) {
      throw new Error('Plugin load timeout must be a positive number.');
    }
    this.pluginsDir = resolve(pluginsDir);
    this.legacyPluginsDirs = legacyPluginsDirs
      .map((directory) => resolve(directory))
      .filter((directory) => directory !== this.pluginsDir);
    this.builtInPluginsDir = builtInPluginsDir ? resolve(builtInPluginsDir) : null;
    if (this.builtInPluginsDir && (typeof getBuiltInPluginState !== 'function' || typeof setBuiltInPluginState !== 'function')) {
      throw new Error('Built-in plugins require persistent state storage.');
    }
    this.getBuiltInPluginState = getBuiltInPluginState;
    this.setBuiltInPluginState = setBuiltInPluginState;
    this.builtInIds = new Set();
    this.builtInState = {};
    this.loadDefinition = loadDefinition;
    this.loadTimeoutMs = loadTimeoutMs;
    this.reservedIds = Object.fromEntries(
      ['auxiliaryPanels', 'themes', 'stylesheets', 'personalities', 'providers', 'shortcuts'].map((type) => [
        type,
        new Set((reservedIds[type] ?? []).map((id) => String(id).toLowerCase())),
      ]),
    );
    this.reservedToolNames = new Set(reservedToolNames.map((name) => String(name).toLowerCase()));
    this.plugins = new Map();
    this.inventory = [];
    this.failures = [];
    this.removedRestartRequired = false;
    this.reloadRequired = false;
    this.importedIds = new Set();
    this.restartPendingIds = new Set();
    this.runtime = new PluginRuntime({ pluginsDir: this.pluginsDir });
  }

  get restartRequired() {
    return this.removedRestartRequired
      || this.inventory.some((plugin) => String(plugin.status).startsWith('pending '));
  }

  async initialize() {
    let entries;
    const migrationFailures = [];
    try {
      await mkdir(this.pluginsDir, { recursive: true });
      for (const legacyDir of this.legacyPluginsDirs) {
        migrationFailures.push(...await this.#migrateLegacyPlugins(legacyDir));
      }
      entries = await readdir(this.pluginsDir, { withFileTypes: true });
    } catch (error) {
      this.plugins = new Map();
      this.inventory = [];
      this.failures = [{
        fileName: 'plugins',
        error: `Plugin directory is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      }];
      return this.getStatus();
    }
    const directories = entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right, 'en'));
    const candidates = [];
    const disabled = [];
    const failures = [...migrationFailures];

    const sources = directories.map((name) => ({ name, builtIn: false }));
    this.builtInIds = new Set();
    if (this.builtInPluginsDir) {
      let state = this.getBuiltInPluginState();
      if (state === null) {
        try {
          state = JSON.parse(await readFile(join(this.pluginsDir, '.avi-built-in-state.json'), 'utf8'));
          if (!state || typeof state !== 'object' || Array.isArray(state)) {
            throw new Error('Built-in plugin state must be an object.');
          }
          state = Object.fromEntries(Object.entries(state).map(([id, enabled]) => [id, enabled === true]));
        } catch (error) {
          state = error.code === 'ENOENT' ? {} : null;
          if (error.code !== 'ENOENT') failures.push({ fileName: '.avi-built-in-state.json', error: String(error) });
        }
        if (state !== null) this.setBuiltInPluginState(state);
      }
      this.builtInState = state ?? {};
      try {
        const builtIns = (await readdir(this.builtInPluginsDir, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'));
        this.builtInIds = new Set(builtIns.map((entry) => entry.name.toLowerCase()));
        sources.unshift(...builtIns.map((entry) => ({ name: entry.name, builtIn: true })));
      } catch (error) {
        failures.push({ fileName: 'built-in-plugins', error: String(error) });
      }
    }

    for (const { name: directoryName, builtIn } of sources) {
      const directory = join(builtIn ? this.builtInPluginsDir : this.pluginsDir, directoryName);
      const sourcePath = join(directory, ENTRYPOINT);
      const disabledPath = join(directory, DISABLED_ENTRYPOINT);
      try {
        this.#requireId(directoryName, 'Plugin directory ID');
        if (!builtIn && this.builtInIds.has(directoryName.toLowerCase())) {
          throw new Error(`Plugin ID "${directoryName}" is reserved by a built-in plugin.`);
        }
        if (builtIn && this.builtInState[directoryName.toLowerCase()] !== true) {
          disabled.push(await this.#readDisabledRecord(directoryName, directory, true));
          continue;
        }
        const [sourceExists, disabledExists] = await Promise.all([
          this.#regularFileExists(sourcePath),
          this.#regularFileExists(disabledPath),
        ]);
        if (sourceExists && disabledExists) {
          throw new Error(`Plugin directory "${directoryName}" contains both ${ENTRYPOINT} and ${DISABLED_ENTRYPOINT}.`);
        }
        if (disabledExists) {
          disabled.push(await this.#readDisabledRecord(directoryName));
          continue;
        }
        if (!sourceExists) throw new Error(`Plugin directory "${directoryName}" does not contain ${ENTRYPOINT}.`);
        this.importedIds.add(directoryName.toLowerCase());
        const candidate = await this.#loadWithTimeout(sourcePath, directoryName);
        if (candidate.id.toLowerCase() !== directoryName.toLowerCase()) {
          throw new Error(`Plugin ID "${candidate.id}" does not match directory "${directoryName}".`);
        }
        candidate.builtIn = builtIn;
        candidates.push(candidate);
      } catch (error) {
        failures.push({
          fileName: `${directoryName}/${ENTRYPOINT}`,
          sourcePath,
          pluginId: ID_PATTERN.test(directoryName) ? directoryName : undefined,
          builtIn,
          directory,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const duplicatePluginIds = new Set(candidates
      .map((candidate) => candidate.id.toLowerCase())
      .filter((id, index, ids) => ids.indexOf(id) !== ids.lastIndexOf(id)));
    const materialized = [];
    const claimed = Object.fromEntries([
      ['plugins', new Map()],
      ['tools', new Map([...this.reservedToolNames].map((name) => [name, 'Avi']))],
      ...['auxiliaryPanels', 'themes', 'stylesheets', 'personalities', 'providers', 'shortcuts'].map((type) => [
        type,
        new Map([...this.reservedIds[type]].map((id) => [id, 'Avi'])),
      ]),
    ]);
    for (const candidate of candidates) {
      try {
        if (duplicatePluginIds.has(candidate.id.toLowerCase())) {
          throw new Error(`Duplicate plugin ID "${candidate.id}".`);
        }
        const nextClaims = Object.fromEntries(Object.entries(claimed).map(([type, ids]) => [
          type,
          new Map(ids),
        ]));
        this.#claim(candidate, nextClaims);
        await this.#materialize(candidate);
        Object.assign(claimed, nextClaims);
        materialized.push(candidate);
      } catch (error) {
        failures.push({
          fileName: basename(candidate.sourcePath),
          sourcePath: candidate.sourcePath,
          pluginId: candidate.id,
          builtIn: candidate.builtIn,
          directory: dirname(candidate.sourcePath),
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    this.plugins = new Map(materialized.map((plugin) => [plugin.id.toLowerCase(), plugin]));
    const loadedIds = new Set(materialized.map((plugin) => plugin.id.toLowerCase()));
    this.inventory = [
      ...materialized.map((plugin) => this.#pluginRecord(plugin)),
      ...disabled,
      ...failures
        .filter((failure) => failure.pluginId && !loadedIds.has(failure.pluginId.toLowerCase()) && !disabled.some((plugin) => plugin.id.toLowerCase() === failure.pluginId.toLowerCase()))
        .map((failure) => this.#disabledRecord(failure.pluginId, {
          fileName: ENTRYPOINT,
          builtIn: failure.builtIn === true,
          directory: failure.directory,
          enabled: true,
          status: 'error',
          error: failure.error,
        })),
    ].sort((left, right) => left.id.localeCompare(right.id, 'en'));
    this.failures = failures;
    try {
      await this.#cleanupMaterialized(new Set(materialized.map((plugin) => plugin.id.toLowerCase())));
    } catch (error) {
      this.failures.push({
        fileName: '.avi',
        error: `Managed plugin context cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
    return this.getStatus();
  }

  list() {
    return this.inventory.map((plugin) => ({ ...plugin }));
  }

  getStatus() {
    return {
      pluginsDir: this.pluginsDir,
      builtInPluginsDir: this.builtInPluginsDir,
      pluginApi: { minVersion: MIN_PLUGIN_API_VERSION, version: PLUGIN_API_VERSION },
      restartRequired: this.restartRequired,
      reloadRequired: this.reloadRequired,
      plugins: this.list(),
      failures: this.getFailures(),
    };
  }

  getFailures() {
    return this.failures.map((failure) => ({ ...failure }));
  }

  getContributions(type) {
    if (!CONTRIBUTION_TYPES.includes(type)) {
      throw new Error(`Unknown plugin contribution type "${type}".`);
    }
    return [...this.plugins.values()].flatMap((plugin) => plugin.contributions[type].map((item) => ({
      pluginId: plugin.id,
      ...item.public,
    })));
  }

  getProviderTypes() {
    return [
      ...[...this.plugins.values()].flatMap((plugin) => plugin.contributions.providers.map((item) => ({
        ...item.public,
        ...item.handlers,
      }))),
      ...this.runtime.listProviderTypes(),
    ];
  }

  async getSettings(id) {
    const plugin = this.#activePlugin(id);
    return {
      id: plugin.id,
      name: plugin.name,
      description: plugin.description,
      sections: await Promise.all(plugin.settings.map(async (section, sectionIndex) => ({
        label: section.label,
        options: await Promise.all(section.options.map(async (option, optionIndex) => {
          const value = await this.#runSettingHandler(
            plugin,
            option.getValue,
            `settings[${sectionIndex}].options[${optionIndex}].getValue`,
          );
          assertPluginSerializable(value, `Plugin "${plugin.id}" setting value`);
          validatePluginSchema(value, option.valueSchema, 'value');
          return {
            title: option.title,
            description: option.description,
            valueSchema: clonePluginValue(option.valueSchema),
            value: clonePluginValue(value),
          };
        })),
      }))),
    };
  }

  async setSetting(id, sectionIndex, optionIndex, value) {
    const plugin = this.#activePlugin(id);
    if (!Number.isInteger(sectionIndex) || sectionIndex < 0
      || !Number.isInteger(optionIndex) || optionIndex < 0) {
      throw new Error('Plugin setting option was not found.');
    }
    const option = plugin.settings[sectionIndex]?.options[optionIndex];
    if (!option) throw new Error('Plugin setting option was not found.');
    assertPluginSerializable(value, 'Plugin setting value');
    validatePluginSchema(value, option.valueSchema, 'value');
    if (option.validate) {
      const result = await this.#runSettingHandler(
        plugin,
        option.validate,
        `settings[${sectionIndex}].options[${optionIndex}].validate`,
        clonePluginValue(value),
      );
      if (result === false || typeof result === 'string') {
        throw new Error(typeof result === 'string' && result.trim()
          ? result
          : `Plugin setting "${option.title}" is invalid.`);
      }
    }
    const oldValue = await this.#runSettingHandler(
      plugin,
      option.getValue,
      `settings[${sectionIndex}].options[${optionIndex}].getValue`,
    );
    assertPluginSerializable(oldValue, `Plugin "${plugin.id}" current setting value`);
    validatePluginSchema(oldValue, option.valueSchema, 'current value');
    await this.#runSettingHandler(
      plugin,
      option.setValue,
      `settings[${sectionIndex}].options[${optionIndex}].setValue`,
      clonePluginValue(oldValue),
      clonePluginValue(value),
    );
    const nextValue = await this.#runSettingHandler(
      plugin,
      option.getValue,
      `settings[${sectionIndex}].options[${optionIndex}].getValue`,
    );
    assertPluginSerializable(nextValue, `Plugin "${plugin.id}" setting value`);
    validatePluginSchema(nextValue, option.valueSchema, 'value');
    return clonePluginValue(nextValue);
  }

  setRuntimeServices(services) {
    this.runtime.setServices(services);
  }

  async activateAll() {
    for (const plugin of this.plugins.values()) {
      try {
        await this.runtime.activate(plugin);
        const record = this.inventory.find((item) => item.id.toLowerCase() === plugin.id.toLowerCase());
        if (record) record.status = 'active';
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.failures.push({
          fileName: basename(plugin.sourcePath),
          sourcePath: plugin.sourcePath,
          pluginId: plugin.id,
          error: `Plugin activation failed: ${message}`,
        });
        this.plugins.delete(plugin.id.toLowerCase());
        const record = this.inventory.find((item) => item.id.toLowerCase() === plugin.id.toLowerCase());
        if (record) Object.assign(record, { status: 'error', error: message, runtimeLoaded: false });
      }
    }
    return this.getStatus();
  }

  deactivateAll(reason = 'shutdown') {
    return this.runtime.deactivateAll(reason);
  }

  getHandlers(type, id) {
    if (!CONTRIBUTION_TYPES.includes(type)) {
      throw new Error(`Unknown plugin contribution type "${type}".`);
    }
    const normalizedId = String(id ?? '').toLowerCase();
    for (const plugin of this.plugins.values()) {
      const contribution = plugin.contributions[type].find((item) => {
        const itemId = type === 'providers'
          ? item.public.descriptor.id
          : item.public.id ?? item.public.name ?? '';
        return String(itemId).toLowerCase() === normalizedId;
      });
      if (contribution) return contribution.handlers;
    }
    return null;
  }

  async setEnabled(id, enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Plugin enabled state must be a boolean.');
    const plugin = this.#inventoryEntry(id);
    if (plugin.enabled !== enabled) {
      if (plugin.builtIn) {
        const nextState = { ...this.builtInState, [plugin.id.toLowerCase()]: enabled };
        this.setBuiltInPluginState(nextState);
        this.builtInState = nextState;
      } else {
        const directory = plugin.directory;
        const source = join(directory, enabled ? DISABLED_ENTRYPOINT : ENTRYPOINT);
        const destination = join(directory, enabled ? ENTRYPOINT : DISABLED_ENTRYPOINT);
        await this.#assertManagedRegularFile(source);
        await this.#assertMissing(destination, `Plugin entrypoint "${basename(destination)}" already exists.`);
        if (!enabled) await this.#writeManifest(directory, plugin);
        await rename(source, destination);
        plugin.fileName = basename(destination);
      }
      plugin.enabled = enabled;
      const key = plugin.id.toLowerCase();
      const loaded = this.plugins.get(key);
      if (enabled) {
        if (loaded) plugin.status = this.runtime.records.has(key) ? 'active' : 'loaded';
        else if (this.restartPendingIds.has(key)) plugin.status = 'pending enable';
        else {
          await this.#activate(plugin);
          this.#markReload(plugin);
        }
      } else if (!loaded) {
        plugin.status = 'disabled';
      } else if (loaded.requiresRestart) {
        plugin.status = 'pending disable';
      } else {
        this.#markReload(plugin);
        const clean = await this.#deactivateLoaded(loaded, 'disabled');
        if (!clean) this.restartPendingIds.add(key);
        Object.assign(plugin, { status: clean ? 'disabled' : 'pending disable', runtimeLoaded: false });
      }
    }
    return { ...plugin, restartRequired: this.restartRequired, reloadRequired: this.reloadRequired };
  }

  async remove(id) {
    const plugin = this.#inventoryEntry(id);
    if (plugin.builtIn) throw new Error('Built-in plugins cannot be removed. Disable the plugin instead.');
    const directory = plugin.directory;
    const directoryStat = await lstat(directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
      throw new Error('The managed plugin package must be a regular directory.');
    }
    const key = plugin.id.toLowerCase();
    const loaded = this.plugins.get(key);
    const clean = loaded ? await this.#deactivateLoaded(loaded, 'removed') : true;
    if (!clean || loaded?.requiresRestart || this.restartPendingIds.has(key)) this.removedRestartRequired = true;
    else if (loaded) this.#markReload(plugin);
    await rm(directory, { recursive: true });
    await rm(join(this.pluginsDir, '.avi', plugin.id), { recursive: true, force: true });
    await rm(join(this.pluginsDir, '.avi-storage', plugin.id), { recursive: true, force: true });
    this.inventory = this.inventory.filter((entry) => entry !== plugin);
    return { id: plugin.id, restartRequired: this.restartRequired, reloadRequired: this.reloadRequired };
  }

  async sideload(sourcePath, { confirmDowngrade = async () => false, createOnly = false } = {}) {
    const source = resolve(sourcePath);
    const extension = extname(source).toLowerCase();
    if (!['.js', '.zip'].includes(extension) || basename(source).startsWith('.')) {
      throw new Error('Only a non-hidden .js or .zip plugin package can be sideloaded.');
    }
    const sourceStat = await lstat(source);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
      throw new Error('The sideload source must be a regular file.');
    }
    await mkdir(this.pluginsDir, { recursive: true });
    const stagingRoot = join(this.pluginsDir, `.install-${randomUUID()}`);
    const stagedPackage = join(stagingRoot, 'package');
    let backup;
    try {
      await mkdir(stagedPackage, { recursive: true });
      if (extension === '.js') {
        await copyFile(source, join(stagedPackage, ENTRYPOINT), 0x1);
      } else {
        let entryCount = 0;
        let uncompressedBytes = 0;
        const archivePaths = new Set();
        await extractZip(source, {
          dir: stagedPackage,
          onEntry: (entry) => {
            const normalized = entry.fileName.replaceAll('\\', '/');
            const normalizedKey = normalized.toLowerCase();
            const mode = (entry.externalFileAttributes >> 16) & 0xFFFF;
            entryCount += 1;
            uncompressedBytes += Number(entry.uncompressedSize ?? 0);
            if (entryCount > MAX_ZIP_ENTRIES || uncompressedBytes > MAX_UNCOMPRESSED_BYTES) {
              throw new Error('ZIP plugin package is too large.');
            }
            if (archivePaths.has(normalizedKey)) {
              throw new Error(`ZIP entry "${entry.fileName}" is duplicated.`);
            }
            archivePaths.add(normalizedKey);
            if (normalized.startsWith('/') || /^[a-z]:\//i.test(normalized)
              || normalized.split('/').includes('..') || (mode & 0o170000) === 0o120000) {
              throw new Error(`ZIP entry "${entry.fileName}" is not safe to extract.`);
            }
          },
        });
      }
      await this.#assertPackageTree(stagedPackage);
      const stagedEntrypoint = join(stagedPackage, ENTRYPOINT);
      await this.#assertManagedRegularFile(stagedEntrypoint);
      const candidate = await this.#loadWithTimeout(stagedEntrypoint, basename(source));
      const key = candidate.id.toLowerCase();
      if (this.builtInIds.has(key)) {
        throw new Error(`Plugin ID "${candidate.id}" is reserved by a built-in plugin.`);
      }
      const matches = this.inventory.filter((plugin) => plugin.id.toLowerCase() === key);
      if (matches.length > 1) {
        throw new Error(`Plugin ID "${candidate.id}" has multiple case-insensitive installation directories. Remove the duplicates before installing.`);
      }
      const existing = matches[0];
      if (createOnly) {
        const installedNames = await readdir(this.pluginsDir);
        if (existing || installedNames.some((name) => name.toLowerCase() === key)) {
          throw new Error(`Plugin ID "${candidate.id}" already exists.`);
        }
      }
      const destination = existing?.directory ?? join(this.pluginsDir, key);
      const installedVersion = existing ? semver.valid(String(existing.version)) : null;
      if (installedVersion && semver.lt(this.#semanticVersion(candidate.version), installedVersion)) {
        const confirmed = await confirmDowngrade({
          id: candidate.id,
          name: candidate.name,
          installedVersion: existing.version,
          incomingVersion: candidate.version,
        });
        if (!confirmed) return null;
      }
      this.#claim(candidate, this.#claimedIds(candidate.id));
      const contextCheck = join(stagingRoot, 'context-check');
      await mkdir(contextCheck, { recursive: true });
      for (const item of candidate.contributions.context) {
        const target = resolve(contextCheck, item.public.path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, item.public.content, { encoding: 'utf8', flag: 'wx' });
      }
      await this.#writeManifest(stagedPackage, candidate);
      if (existing?.enabled === false) {
        await rename(join(stagedPackage, ENTRYPOINT), join(stagedPackage, DISABLED_ENTRYPOINT));
      }
      if (createOnly) {
        await mkdir(destination);
        try {
          for (const entry of await readdir(stagedPackage)) {
            await rename(join(stagedPackage, entry), join(destination, entry));
          }
        } catch (error) {
          await rm(destination, { recursive: true, force: true });
          throw error;
        }
      } else {
        try {
          await lstat(destination);
          backup = join(this.pluginsDir, `.backup-${candidate.id}-${randomUUID()}`);
          await rename(destination, backup);
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error;
        }
        try {
          await rename(stagedPackage, destination);
        } catch (error) {
          if (backup) {
            try {
              await rename(backup, destination);
              backup = null;
            } catch (rollbackError) {
              throw new Error(
                `Plugin installation failed and the previous version could not be restored. Recovery copy: ${backup}. Install error: ${error instanceof Error ? error.message : String(error)}. Rollback error: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}.`,
              );
            }
          }
          throw error;
        }
      }
      if (backup) {
        try {
          await rm(backup, { recursive: true, force: true });
          backup = null;
        } catch (error) {
          this.failures.push({
            fileName: basename(backup),
            error: `Plugin recovery backup cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
      }
      if (this.importedIds.has(key)) {
        // Relative imports are cached by URL without the entrypoint cache-busting query, so a
        // replaced package with extra modules would keep running old module code until restart.
        const entries = await readdir(destination, { recursive: true });
        if (entries.some((entry) => /\.[cm]?js$/i.test(entry) && entry !== ENTRYPOINT && entry !== DISABLED_ENTRYPOINT)) {
          this.restartPendingIds.add(key);
        }
      }
      const record = existing?.enabled === false
        ? this.#disabledRecord(candidate.id, {
            name: candidate.name,
            description: candidate.description,
            version: candidate.version,
            directory: destination,
            status: 'disabled',
          })
        : this.#pluginRecord(candidate, {
            directory: destination,
            status: 'pending enable',
            runtimeLoaded: false,
          });
      this.inventory = [
        ...this.inventory.filter((plugin) => plugin.id.toLowerCase() !== key),
        record,
      ].sort((left, right) => left.id.localeCompare(right.id, 'en'));
      if (record.enabled) {
        const loaded = this.plugins.get(key);
        if (loaded?.requiresRestart || this.restartPendingIds.has(key)) {
          Object.assign(record, { status: loaded ? 'pending update' : 'pending enable', runtimeLoaded: !!loaded });
        } else if (loaded && !(await this.#deactivateLoaded(loaded, 'updated'))) {
          this.restartPendingIds.add(key);
          record.status = 'pending update';
        } else {
          await this.#activate(record);
          this.#markReload(existing);
          this.#markReload(record);
        }
      }
      return {
        id: candidate.id,
        name: candidate.name,
        version: candidate.version,
        path: join(destination, ENTRYPOINT),
        replaced: !!existing,
        restartRequired: this.restartRequired,
        reloadRequired: this.reloadRequired,
      };
    } finally {
      try {
        await rm(stagingRoot, { recursive: true, force: true });
      } catch (error) {
        this.failures.push({
          fileName: basename(stagingRoot),
          error: `Plugin installation staging cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
  }

  #pluginRecord(plugin, overrides = {}) {
    return {
      id: plugin.id,
      builtIn: plugin.builtIn === true,
      name: plugin.name,
      description: plugin.description,
      version: plugin.version,
      status: 'loaded',
      enabled: true,
      runtimeLoaded: true,
      directory: dirname(plugin.sourcePath),
      fileName: ENTRYPOINT,
      apiVersion: plugin.apiVersion,
      compatibilityWarnings: [...plugin.compatibilityWarnings],
      capabilities: [...plugin.capabilities],
      contributions: Object.fromEntries(CONTRIBUTION_TYPES.map((type) => [
        type,
        plugin.contributions[type].length,
      ])),
      settings: plugin.settings.length,
      ...overrides,
    };
  }

  async #activate(record) {
    const key = record.id.toLowerCase();
    try {
      this.importedIds.add(key);
      const candidate = await this.#loadWithTimeout(join(record.directory, ENTRYPOINT), record.id);
      if (candidate.id.toLowerCase() !== key) {
        throw new Error(`Plugin ID "${candidate.id}" does not match directory "${basename(record.directory)}".`);
      }
      candidate.builtIn = record.builtIn === true;
      this.#claim(candidate, this.#claimedIds(candidate.id));
      const runtimeTools = [...this.runtime.tools.keys()].map((toolKey) => toolKey.split('\0')[1]);
      for (const item of candidate.contributions.tools) {
        const name = item.public.name ?? item.public.id;
        if (runtimeTools.includes(name.toLowerCase())) throw new Error(`Tool "${name}" is already registered by another plugin.`);
      }
      for (const item of candidate.contributions.providers) {
        const id = item.public.descriptor.id;
        if (this.runtime.providerTypes.has(id.toLowerCase())) throw new Error(`Provider type "${id}" is already registered by another plugin.`);
      }
      await this.#materialize(candidate);
      this.plugins.set(key, candidate);
      try {
        await this.runtime.activate(candidate);
      } catch (error) {
        this.plugins.delete(key);
        await rm(join(this.pluginsDir, '.avi', candidate.id), { recursive: true, force: true });
        throw new Error(`Plugin activation failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      delete record.error;
      Object.assign(record, this.#pluginRecord(candidate, { status: 'active' }));
    } catch (error) {
      Object.assign(record, {
        status: 'error',
        runtimeLoaded: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return record;
  }

  async #deactivateLoaded(plugin, reason) {
    const clean = await this.runtime.deactivate(plugin.id, reason);
    this.plugins.delete(plugin.id.toLowerCase());
    await rm(join(this.pluginsDir, '.avi', plugin.id), { recursive: true, force: true });
    return clean;
  }

  #markReload(record) {
    if (RENDERER_CONTRIBUTION_TYPES.some((type) => record?.contributions?.[type] > 0)
      || record?.capabilities?.some((capability) => RENDERER_CAPABILITIES.includes(capability))) {
      this.reloadRequired = true;
    }
  }

  #claimedIds(pluginId) {
    const claimed = Object.fromEntries([
      ['plugins', new Map()],
      ['tools', new Map([...this.reservedToolNames].map((name) => [name, 'Avi']))],
      ...['auxiliaryPanels', 'themes', 'stylesheets', 'personalities', 'providers', 'shortcuts'].map((type) => [
        type,
        new Map([...this.reservedIds[type]].map((id) => [id, 'Avi'])),
      ]),
    ]);
    for (const plugin of this.plugins.values()) {
      if (plugin.id.toLowerCase() !== pluginId.toLowerCase()) this.#claim(plugin, claimed);
    }
    return claimed;
  }

  #disabledRecord(id, overrides = {}) {
    return {
      id,
      builtIn: false,
      name: id,
      description: '',
      version: '',
      status: 'disabled',
      enabled: false,
      runtimeLoaded: false,
      directory: join(this.pluginsDir, id),
      fileName: DISABLED_ENTRYPOINT,
      apiVersion: null,
      compatibilityWarnings: [],
      capabilities: [],
      contributions: Object.fromEntries(CONTRIBUTION_TYPES.map((type) => [type, 0])),
      settings: 0,
      ...overrides,
    };
  }

  #inventoryEntry(id) {
    const normalized = this.#requireId(id, 'Plugin ID');
    const plugin = this.inventory.find((entry) => entry.id.toLowerCase() === normalized.toLowerCase());
    if (!plugin) throw new Error(`Plugin "${normalized}" is not managed by Avi.`);
    return plugin;
  }

  #activePlugin(id) {
    const normalized = this.#requireId(id, 'Plugin ID');
    const plugin = this.plugins.get(normalized.toLowerCase());
    if (!plugin || !this.runtime.records.has(normalized.toLowerCase())) {
      throw new Error(`Plugin "${normalized}" is not active.`);
    }
    return plugin;
  }

  async #runSettingHandler(plugin, handler, label, ...args) {
    let timeout;
    try {
      return await Promise.race([
        Promise.resolve().then(() => handler(...args)),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error(`Plugin "${plugin.id}" ${label} timed out.`)), this.loadTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  async #assertManagedRegularFile(path) {
    const file = await lstat(path);
    if (!file.isFile() || file.isSymbolicLink()) {
      throw new Error('The managed plugin source must be a regular file.');
    }
  }

  async #assertMissing(path, message) {
    try {
      await lstat(path);
      throw new Error(message);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }

  async #regularFileExists(path) {
    try {
      const entry = await lstat(path);
      if (entry.isSymbolicLink()) throw new Error(`Plugin path "${path}" cannot be a symbolic link.`);
      return entry.isFile();
    } catch (error) {
      if (error?.code === 'ENOENT') return false;
      throw error;
    }
  }

  async #readDisabledRecord(id, directory = join(this.pluginsDir, id), builtIn = false) {
    try {
      const manifest = JSON.parse(await readFile(join(directory, MANIFEST), 'utf8'));
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
        || manifest.id?.toLowerCase() !== id.toLowerCase()) {
        throw new Error('manifest metadata does not match its plugin directory');
      }
      return this.#disabledRecord(id, {
        builtIn,
        directory,
        fileName: builtIn ? ENTRYPOINT : DISABLED_ENTRYPOINT,
        name: this.#requireText(manifest.name, 'Plugin name'),
        description: manifest.description == null ? '' : this.#requireText(manifest.description, 'Plugin description'),
        version: this.#requireText(manifest.version, 'Plugin version'),
      });
    } catch (error) {
      return this.#disabledRecord(id, {
        builtIn,
        directory,
        fileName: builtIn ? ENTRYPOINT : DISABLED_ENTRYPOINT,
        error: `Disabled plugin metadata is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  async #migrateLegacyPlugins(legacyDir) {
    const failures = [];
    const moves = [];
    try {
      for (const entry of await readdir(legacyDir, { withFileTypes: true })) {
        if (entry.name === '.avi' || entry.name.startsWith('.install-')) continue;
        if (entry.name === '.avi-storage' && entry.isDirectory()) {
          const storageRoot = join(legacyDir, entry.name);
          for (const store of await readdir(storageRoot)) {
            moves.push([join(storageRoot, store), join(this.pluginsDir, entry.name, store)]);
          }
        } else moves.push([join(legacyDir, entry.name), join(this.pluginsDir, entry.name)]);
      }
    } catch (error) {
      if (error.code === 'ENOENT') return failures;
      return [{ fileName: 'plugins', error: `Legacy plugin directory could not be read: ${error.message}` }];
    }
    for (const [source, destination] of moves) {
      try {
        const exists = await lstat(destination).then(() => true, (error) => {
          if (error.code === 'ENOENT') return false;
          throw error;
        });
        if (exists) throw new Error(`"${destination}" already exists; the legacy copy was kept.`);
        await mkdir(dirname(destination), { recursive: true });
        await rename(source, destination).catch(async (error) => {
          if (error.code !== 'EXDEV') throw error;
          await cp(source, destination, { recursive: true, errorOnExist: true, force: false });
          await rm(source, { recursive: true, force: true });
        });
      } catch (error) {
        failures.push({
          fileName: basename(source),
          sourcePath: source,
          error: `Legacy plugin migration failed: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    if (!failures.length) {
      try {
        await rm(legacyDir, { recursive: true, force: true });
      } catch (error) {
        failures.push({ fileName: 'plugins', error: `Legacy plugin directory cleanup failed: ${error.message}` });
      }
    }
    return failures;
  }

  async #writeManifest(directory, plugin) {
    await writeFile(join(directory, MANIFEST), `${JSON.stringify({
      id: plugin.id,
      name: plugin.name,
      description: plugin.description ?? '',
      version: plugin.version,
    }, null, 2)}\n`, 'utf8');
  }

  async #assertPackageTree(root) {
    const visit = async (directory) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        const info = await lstat(path);
        if (info.isSymbolicLink()) throw new Error(`Plugin package cannot contain symbolic link "${relative(root, path)}".`);
        if (info.isDirectory()) await visit(path);
        else if (!info.isFile()) throw new Error(`Plugin package entry "${relative(root, path)}" is not a regular file.`);
      }
    };
    await visit(root);
  }

  #semanticVersion(version) {
    const normalized = semver.valid(String(version));
    if (!normalized) throw new Error(`Plugin version "${version}" must be a valid semantic version.`);
    return normalized;
  }

  async #loadWithTimeout(sourcePath, label) {
    let timeout;
    try {
      return await Promise.race([
        this.#load(sourcePath),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(
            new Error(`Plugin "${label}" did not load within ${this.loadTimeoutMs} ms.`),
          ), this.loadTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  async #load(sourcePath) {
    const sourceStat = await lstat(sourcePath);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
      throw new Error('Plugin source must be a regular file.');
    }
    const moduleUrl = pathToFileURL(sourcePath);
    moduleUrl.searchParams.set('avi', `${Date.now()}-${randomUUID()}`);
    if (this.loadDefinition) {
      return this.#validateDefinition(await this.loadDefinition(moduleUrl.href), sourcePath);
    }
    const module = await import(moduleUrl.href);
    const definition = typeof module.default === 'function'
      ? await module.default(pluginApi)
      : module.default;
    return this.#validateDefinition(definition, sourcePath);
  }

  #validateDefinition(definition, sourcePath) {
    if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
      throw new Error('Plugin default export must be an object or async factory.');
    }
    const { apiVersion, minApiVersion = apiVersion } = definition;
    const supported = `this Avi supports Plugin API v${MIN_PLUGIN_API_VERSION}–v${PLUGIN_API_VERSION}`;
    if (!Number.isInteger(apiVersion) || !Number.isInteger(minApiVersion) || minApiVersion > apiVersion) {
      throw new Error('Plugin apiVersion and minApiVersion must be integers, with minApiVersion not greater than apiVersion.');
    }
    if (apiVersion < MIN_PLUGIN_API_VERSION) {
      throw new Error(`Plugin apiVersion ${apiVersion} is no longer supported; ${supported}.`);
    }
    if (minApiVersion > PLUGIN_API_VERSION) {
      throw new Error(`Plugin requires Plugin API v${minApiVersion} or newer (apiVersion ${apiVersion}); ${supported}. Update Avi.`);
    }
    const compatibilityWarnings = apiVersion > PLUGIN_API_VERSION ? [] : null;
    const unsupported = Object.keys(definition).filter((key) => !DEFINITION_FIELDS.has(key));
    if (unsupported.length && !compatibilityWarnings) {
      throw new Error(`Plugin definition does not support field "${unsupported[0]}".`);
    }
    compatibilityWarnings?.push(...unsupported.map((key) => `Definition field "${key}" was ignored.`));
    const id = this.#requireId(definition.id, 'Plugin ID');
    const name = this.#requireText(definition.name, 'Plugin name');
    const version = this.#requireText(definition.version, 'Plugin version');
    this.#semanticVersion(version);
    const description = definition.description == null
      ? ''
      : this.#requireText(definition.description, 'Plugin description');
    let requestedCapabilities = definition.capabilities ?? [];
    if (compatibilityWarnings && Array.isArray(requestedCapabilities)) {
      const unknownCapabilities = requestedCapabilities
        .filter((item) => !PLUGIN_CAPABILITIES.includes(String(item ?? '').trim()));
      compatibilityWarnings.push(...unknownCapabilities.map((item) => `Capability "${item}" was ignored.`));
      requestedCapabilities = requestedCapabilities.filter((item) => !unknownCapabilities.includes(item));
    }
    const capabilities = this.runtime.validateCapabilities(requestedCapabilities);
    if (definition.activate != null && typeof definition.activate !== 'function') {
      throw new Error('Plugin activate must be a function.');
    }
    if (definition.deactivate != null && typeof definition.deactivate !== 'function') {
      throw new Error('Plugin deactivate must be a function.');
    }
    if (definition.requiresRestart != null && typeof definition.requiresRestart !== 'boolean') {
      throw new Error('Plugin requiresRestart must be a boolean.');
    }
    const contributions = definition.contributions ?? {};
    if (!contributions || typeof contributions !== 'object' || Array.isArray(contributions)) {
      throw new Error('Plugin contributions must be an object.');
    }
    const unknown = Object.keys(contributions).filter((key) => !CONTRIBUTION_TYPES.includes(key));
    if (unknown.length && !compatibilityWarnings) throw new Error(`Unknown contribution type "${unknown[0]}".`);
    compatibilityWarnings?.push(...unknown.map((key) => `Contribution type "${key}" was ignored.`));

    return {
      id,
      name,
      description,
      version,
      apiVersion,
      sourcePath,
      capabilities,
      activate: definition.activate,
      deactivate: definition.deactivate,
      requiresRestart: definition.requiresRestart === true,
      contributions: Object.fromEntries(CONTRIBUTION_TYPES.map((type) => [
        type,
        this.#validateContributions(type, contributions[type] ?? [], compatibilityWarnings),
      ])),
      settings: this.#validateSettings(definition.settings ?? [], compatibilityWarnings),
      compatibilityWarnings: compatibilityWarnings ?? [],
    };
  }

  #validateSettings(sections, compatibilityWarnings) {
    if (!Array.isArray(sections)) throw new Error('Plugin settings must be an array.');
    return sections.map((section, sectionIndex) => {
      if (!section || typeof section !== 'object' || Array.isArray(section)) {
        throw new Error(`settings[${sectionIndex}] must be an object.`);
      }
      const unsupportedSection = Object.keys(section).filter((key) => !['label', 'options'].includes(key));
      if (unsupportedSection.length && !compatibilityWarnings) {
        throw new Error(`settings[${sectionIndex}] does not support field "${unsupportedSection[0]}".`);
      }
      compatibilityWarnings?.push(...unsupportedSection.map((key) => `Field "settings[${sectionIndex}].${key}" was ignored.`));
      const label = this.#requireText(section.label, `settings[${sectionIndex}] label`);
      if (!Array.isArray(section.options) || section.options.length === 0) {
        throw new Error(`settings[${sectionIndex}] options must be a non-empty array.`);
      }
      return {
        label,
        options: section.options.map((option, optionIndex) => {
          const path = `settings[${sectionIndex}].options[${optionIndex}]`;
          if (!option || typeof option !== 'object' || Array.isArray(option)) {
            throw new Error(`${path} must be an object.`);
          }
          const supported = ['title', 'description', 'valueSchema', 'getValue', 'setValue', 'validate'];
          const unsupportedOption = Object.keys(option).filter((key) => !supported.includes(key));
          if (unsupportedOption.length && !compatibilityWarnings) {
            throw new Error(`${path} does not support field "${unsupportedOption[0]}".`);
          }
          compatibilityWarnings?.push(...unsupportedOption.map((key) => `Field "${path}.${key}" was ignored.`));
          const valueSchema = this.#normalizeSettingSchema(option.valueSchema, `${path}.valueSchema`);
          if (typeof option.getValue !== 'function') throw new Error(`${path} requires a getValue function.`);
          if (typeof option.setValue !== 'function') throw new Error(`${path} requires a setValue function.`);
          if (option.validate != null && typeof option.validate !== 'function') {
            throw new Error(`${path} validate must be a function.`);
          }
          return {
            title: this.#requireText(option.title, `${path} title`),
            description: option.description == null ? '' : this.#requireText(option.description, `${path} description`),
            valueSchema,
            getValue: option.getValue,
            setValue: option.setValue,
            validate: option.validate,
          };
        }),
      };
    });
  }

  #normalizeSettingSchema(value, path) {
    this.#requireObject(value, path);
    this.#assertSerializable(value, path);
    const schema = clonePluginValue(value);
    if (schema.enums !== undefined) {
      if (schema.enum !== undefined) throw new Error(`${path} cannot define both enum and enums.`);
      schema.enum = schema.enums;
      delete schema.enums;
    }
    if (schema.itemsSchema !== undefined) {
      if (schema.items !== undefined) throw new Error(`${path} cannot define both items and itemsSchema.`);
      schema.items = schema.itemsSchema;
      delete schema.itemsSchema;
    }
    const supportedTypes = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object']);
    if (!supportedTypes.has(schema.type)) throw new Error(`${path}.type is not supported.`);
    if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
      throw new Error(`${path}.enum must be a non-empty array.`);
    }
    if (schema.default !== undefined) validatePluginSchema(schema.default, schema, `${path}.default`);
    if (schema.pattern !== undefined) {
      if (typeof schema.pattern !== 'string') throw new Error(`${path}.pattern must be a string.`);
      try {
        new RegExp(schema.pattern);
      } catch {
        throw new Error(`${path}.pattern must be a valid regular expression.`);
      }
    }
    if (schema.$displayMode !== undefined && schema.$displayMode !== 'inline') {
      throw new Error(`${path}.$displayMode must be "inline".`);
    }
    for (const annotation of ['$label', '$description']) {
      if (schema[annotation] !== undefined && typeof schema[annotation] !== 'string') {
        throw new Error(`${path}.${annotation} must be a string.`);
      }
    }
    if (schema.type === 'array') {
      if (!schema.items) throw new Error(`${path}.items is required for arrays.`);
      schema.items = this.#normalizeSettingSchema(schema.items, `${path}.items`);
    }
    if (schema.type === 'object') {
      if (schema.required !== undefined && (!Array.isArray(schema.required)
        || schema.required.some((key) => typeof key !== 'string'))) {
        throw new Error(`${path}.required must be an array of property names.`);
      }
      if (!schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) {
        schema.properties = {};
      } else {
        schema.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, child]) => [
          key,
          this.#normalizeSettingSchema(child, `${path}.properties.${key}`),
        ]));
      }
    }
    return schema;
  }

  #validateContributions(type, values, compatibilityWarnings) {
    if (!Array.isArray(values)) throw new Error(`${type} contributions must be an array.`);
    const identifiers = new Set();
    return values.map((value, index) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`${type}[${index}] must be an object.`);
      }
      const unsupported = Object.keys(value).filter((key) => !CONTRIBUTION_FIELDS[type].has(key));
      if (unsupported.length && !compatibilityWarnings) {
        throw new Error(`${type}[${index}] does not support field "${unsupported[0]}".`);
      }
      compatibilityWarnings?.push(...unsupported.map((key) => `Field "${type}[${index}].${key}" was ignored.`));
      const descriptor = {};
      const handlers = {};
      for (const [key, item] of Object.entries(value)) {
        if (unsupported.includes(key)) continue;
        if (typeof item === 'function') {
          if (!HANDLER_KEYS[type].has(key)) {
            throw new Error(`${type}[${index}] does not support handler "${key}".`);
          }
          handlers[key] = item;
        } else descriptor[key] = item;
      }
      this.#assertSerializable(descriptor, `${type}[${index}]`);
      const identity = type === 'context'
        ? this.#validateContextDescriptor(descriptor, index)
        : type === 'providers'
          ? this.#requireId(descriptor.descriptor?.id, `${type}[${index}] descriptor ID`)
          : this.#requireId(descriptor.id ?? descriptor.name, `${type}[${index}] ID`);
      const normalized = identity.toLowerCase();
      if (identifiers.has(normalized)) throw new Error(`Duplicate ${type} ID "${identity}".`);
      identifiers.add(normalized);
      if (type === 'mcps') {
        this.#requireText(descriptor.name, `MCP "${identity}" name`);
        this.#requireObject(descriptor.config, `MCP "${identity}" config`);
        descriptor.config = normalizeMcpServer(descriptor.config);
      }
      if (type === 'tools') {
        this.#requireText(descriptor.name, `Tool "${identity}" name`);
        this.#requireText(descriptor.description, `Tool "${identity}" description`);
        this.#requireObject(descriptor.inputSchema, `Tool "${identity}" inputSchema`);
        if (
          descriptor.forcedTruncationLength !== undefined
          && (!Number.isInteger(descriptor.forcedTruncationLength) || descriptor.forcedTruncationLength <= 0)
        ) {
          throw new Error(`Tool "${identity}" forcedTruncationLength must be a positive integer.`);
        }
        if (typeof handlers.execute !== 'function') throw new Error(`Tool "${identity}" requires an execute function.`);
      }
      if (type === 'auxiliaryPanels') {
        this.#requireText(descriptor.title, `Panel "${identity}" title`);
        if (typeof handlers.load !== 'function') throw new Error(`Panel "${identity}" requires a load function.`);
      }
      if (type === 'stylesheets') {
        this.#requireText(descriptor.css, `Stylesheet "${identity}" css`);
      }
      if (type === 'themes') {
        this.#requireText(descriptor.name, `Theme "${identity}" name`);
        this.#requireText(descriptor.tagline, `Theme "${identity}" tagline`);
        this.#requireText(descriptor.css, `Theme "${identity}" css`);
        if (descriptor.emptyChatBackground != null && typeof descriptor.emptyChatBackground !== 'boolean') {
          throw new Error(`Theme "${identity}" emptyChatBackground must be a boolean.`);
        }
      }
      if (type === 'shortcuts') {
        this.#requireText(descriptor.title, `Shortcut "${identity}" title`);
        descriptor.pattern = normalizeShortcut(descriptor.pattern);
        for (const field of ['supportsGlobal', 'global']) {
          if (descriptor[field] !== undefined && typeof descriptor[field] !== 'boolean') throw new Error(`Shortcut ${field} must be a boolean.`);
        }
        if (descriptor.global && !descriptor.supportsGlobal) throw new Error('Global shortcuts must declare supportsGlobal.');
        if (typeof handlers.execute !== 'function') throw new Error('Shortcut requires an execute function.');
      }
      if (type === 'personalities') {
        this.#requireText(descriptor.name, `Personality "${identity}" name`);
        this.#requireText(descriptor.description, `Personality "${identity}" description`);
        this.#requireText(descriptor.instructions, `Personality "${identity}" instructions`);
      }
      if (type === 'providers') {
        this.#requireText(descriptor.descriptor.name, `Provider "${identity}" name`);
        for (const method of ['createBody', 'request', 'eventsFrom']) {
          if (typeof handlers[method] !== 'function') {
            throw new Error(`Provider "${identity}" requires a ${method} function.`);
          }
        }
        try {
          normalizeProviderHarness(descriptor.descriptor.harness);
        } catch (error) {
          throw new Error(`Provider "${identity}": ${error.message}`);
        }
      }
      return { public: descriptor, handlers };
    });
  }

  #validateContextDescriptor(descriptor, index) {
    const path = this.#requireText(descriptor.path, `context[${index}] path`).replaceAll('\\', '/');
    if (isAbsolute(path) || path.startsWith('/') || path.split('/').some((part) => part === '..')) {
      throw new Error(`Context path "${path}" escapes the plugin context root.`);
    }
    if (path.split('/').some((part) => !part || part === '.')) {
      throw new Error(`Context path "${path}" is invalid.`);
    }
    if (typeof descriptor.content !== 'string') {
      throw new Error(`Context file "${path}" content must be a string.`);
    }
    descriptor.path = path;
    return path;
  }

  #claim(plugin, claimed) {
    this.#claimId(claimed.plugins, plugin.id, plugin.id, 'plugin');
    for (const item of plugin.contributions.tools) {
      this.#claimId(claimed.tools, item.public.name ?? item.public.id, plugin.id, 'tool');
    }
    for (const type of ['auxiliaryPanels', 'themes', 'stylesheets', 'personalities', 'providers', 'shortcuts']) {
      for (const item of plugin.contributions[type]) {
        const id = type === 'providers'
          ? item.public.descriptor.id
          : item.public.id ?? item.public.name;
        this.#claimId(claimed[type], id, plugin.id, type);
      }
    }
  }

  #claimId(collection, id, pluginId, type) {
    const normalized = id.toLowerCase();
    const owner = collection.get(normalized);
    if (owner) throw new Error(`Duplicate ${type} ID "${id}" from plugins "${owner}" and "${pluginId}".`);
    collection.set(normalized, pluginId);
  }

  async #materialize(plugin) {
    const pluginRoot = join(this.pluginsDir, '.avi', plugin.id);
    const root = join(pluginRoot, 'context');
    const temporary = join(this.pluginsDir, '.avi', `${plugin.id}.${randomUUID()}.tmp`);
    const temporaryContext = join(temporary, 'context');
    const backup = `${pluginRoot}.${randomUUID()}.backup`;
    let backedUp = false;
    await mkdir(temporaryContext, { recursive: true });
    try {
      for (const item of plugin.contributions.context) {
        const target = resolve(temporaryContext, item.public.path);
        if (relative(temporaryContext, target).startsWith(`..${sep}`) || target === temporaryContext) {
          throw new Error(`Context path "${item.public.path}" escapes the plugin context root.`);
        }
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, item.public.content, { encoding: 'utf8', flag: 'wx' });
      }
      await mkdir(dirname(pluginRoot), { recursive: true });
      try {
        await rename(pluginRoot, backup);
        backedUp = true;
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      await rename(temporary, pluginRoot);
      await rm(backup, { recursive: true, force: true });
      const canonicalRoot = await realpath(root);
      const rootStat = await stat(canonicalRoot);
      if (!rootStat.isDirectory()) throw new Error('Materialized context root is invalid.');
      plugin.contributions.context = plugin.contributions.context.map((item) => ({
        ...item,
        public: { path: item.public.path, root: canonicalRoot },
      }));
    } catch (error) {
      await rm(temporary, { recursive: true, force: true });
      if (backedUp) {
        await rm(pluginRoot, { recursive: true, force: true });
        await rename(backup, pluginRoot);
      }
      throw error;
    }
  }

  async #cleanupMaterialized(activeIds) {
    const storageRoot = join(this.pluginsDir, '.avi');
    let entries;
    try {
      entries = await readdir(storageRoot, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.isSymbolicLink() && !activeIds.has(entry.name.toLowerCase())) {
        await rm(join(storageRoot, entry.name), { recursive: true, force: true });
      }
    }
  }

  #requireId(value, label) {
    const id = this.#requireText(value, label);
    if (!ID_PATTERN.test(id)) throw new Error(`${label} "${id}" is invalid.`);
    return id;
  }

  #requireText(value, label) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required.`);
    return value.trim();
  }

  #requireObject(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${label} must be an object.`);
    }
    return value;
  }

  #assertSerializable(value, label) {
    const seen = new Set();
    const visit = (item, path) => {
      if (item === null || ['string', 'boolean'].includes(typeof item)) return;
      if (typeof item === 'number' && Number.isFinite(item)) return;
      if (typeof item === 'undefined' || typeof item === 'bigint' || typeof item === 'symbol' || typeof item === 'function') {
        throw new Error(`${path} is not serializable.`);
      }
      if (typeof item !== 'object') throw new Error(`${path} is not serializable.`);
      if (seen.has(item)) throw new Error(`${path} contains a circular reference.`);
      const prototype = Object.getPrototypeOf(item);
      if (!Array.isArray(item) && prototype !== Object.prototype && prototype !== null) {
        throw new Error(`${path} must contain only plain objects and arrays.`);
      }
      seen.add(item);
      if (Array.isArray(item)) item.forEach((child, index) => visit(child, `${path}[${index}]`));
      else Object.entries(item).forEach(([key, child]) => visit(child, `${path}.${key}`));
      seen.delete(item);
    };
    visit(value, label);
  }
}

export { EMPTY_CONTRIBUTIONS };
