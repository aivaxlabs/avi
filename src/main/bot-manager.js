import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { basename, dirname, isAbsolute, join } from 'node:path';
import {
  claimBotPriorityItem,
  clearBotPriorityQueue,
  clearConversationMessages,
  completeBotPriorityItem,
  createBot,
  createConversation,
  deleteBot,
  deleteConversation,
  getBot,
  getBotByConversation,
  getBotRoutineSchedule,
  getBotSchedulerSnoozeUntil,
  clearBotImportantUnread,
  getBotSettings,
  getConversation,
  getBotProactiveHistory,
  getLastProactiveRoundAt,
  getLatestBoundaryMessageId,
  getLatestMessage,
  getRecentTurnMessages,
  getMessage,
  getMessages,
  enqueueBotPriorityItem,
  incrementBotImportantUnread,
  listAllConversations,
  listBotPriorityItems,
  listBots,
  listModelRouters,
  releaseBotPriorityItem,
  releaseStaleBotPriorityClaims,
  removeBotPriorityItem,
  reorderBotPriorityQueue,
  setBotConversation,
  setBotRoutineSchedule,
  setBotSchedulerSnoozeUntil,
  setLastProactiveRoundAt,
  updateBot,
  updateBotScheduler,
  updateConversation,
  updateConversationProject,
  updateMessage,
} from './database.js';
import {
  isWithinActivationWindow,
  describeActivationWindow,
} from './bot-scheduling.js';
import {
  BOT_ACTIVITY_CATEGORIES,
  appendBotActivity,
  ensureBotWorkStateFiles,
  readActivityFile,
} from './bot-work-state.js';
import {
  MAX_ROUTINE_NAME_LENGTH,
  ROUTINES_FILE,
  emptyRoutinesDocument,
  observeRoutineSchedule,
  parseRoutines,
  parseRoutinesFile,
  routineNextRunAt,
  serializeRoutines,
} from './bot-routines.js';
import { suggestBotActivations } from './bot-proactive.js';
import { readWatchedFile, watchFile } from './watched-file.js';
import { profilePaths } from './profiles.js';
import { taskTools } from './tools/tasks.js';
import { traceError, traceInfo } from './trace-log.js';
import {
  quoteMatches,
  reactionEmojis,
  userMessageDeliveredResult,
  userReactionDeliveredResult,
} from '../shared/bot-chat.js';

const TICK_INTERVAL_MS = 30_000;
const PROACTIVE_INTERVAL_MS = { few: 3 * 3_600_000, more: 3_600_000 };
const SNOOZE_DURATIONS_MINUTES = new Set([60, 360, 1_440]);
const DEFAULT_BOT_INSTRUCTIONS = '# Instructions\n\nDurable instructions for this bot. Update this file directly; it is reloaded automatically.\n\nRecord user-requested preference changes in MEMORY.md instead of here when they are general working style rather than bot identity.\n';

async function replaceBotFile(path, contents, expected) {
  const temporaryPath = join(path, '..', `.tmp-${randomUUID()}`);
  try {
    await writeFile(temporaryPath, contents, 'utf8');
    // 2026-12-16: Keep the check and rename in one turn so two editor saves cannot both pass a stale check.
    if (expected !== undefined && readWatchedFile(path) !== expected) {
      throw new Error(`${basename(path)} changed. Copy your edits and reopen Work before saving.`);
    }
    renameSync(temporaryPath, path);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

const WORK_FILES = Object.freeze({
  'BOT.md': DEFAULT_BOT_INSTRUCTIONS,
  'MEMORY.md': '# Memory\n\nDurable knowledge for this bot across activations.\n',
});
const LEGACY_MIGRATION_MARKER = 'legacy-migrated.json';

function assertBotModelAllowed(modelId) {
  if (listModelRouters().some((router) => router.id === modelId && router.mode === 'fusion')) {
    throw new Error('Bots cannot use Fusion routers. Choose a regular model or another router.');
  }
}

function defaultWorkingFolder(botId) {
  return join(profilePaths().bots, botId);
}

export function resolveBotWorkingFolder(bot) {
  return bot?.workingFolder || defaultWorkingFolder(bot?.id ?? 'unknown');
}

export function resolveBotDataFolder(bot) {
  return join(resolveBotWorkingFolder(bot), '.avi-bots', bot?.id ?? 'unknown');
}

function escapeMarkupText(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

async function writeIfMissing(filePath, contents) {
  try {
    await writeFile(filePath, contents, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
  }
}

export async function ensureBotFolders(bot) {
  const workingFolder = resolveBotWorkingFolder(bot);
  const dataFolder = resolveBotDataFolder(bot);
  await mkdir(dataFolder, { recursive: true });
  await writeIfMissing(join(dataFolder, '.gitignore'), '*\n');
  const memoryPath = join(dataFolder, 'MEMORY.md');
  try {
    await readFile(memoryPath, 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    let contents = WORK_FILES['MEMORY.md'];
    try {
      contents = await readFile(join(workingFolder, 'MEMORY.md'), 'utf8');
    } catch (readError) {
      if (readError?.code !== 'ENOENT') throw readError;
    }
    await writeIfMissing(memoryPath, contents);
  }
  await ensureBotWorkStateFiles(dataFolder);
  return { workingFolder, dataFolder };
}

function normalizeBotDescription(value = '') {
  if (typeof value !== 'string') throw new Error('Bot description must be text.');
  const description = value.replace(/\r\n?/g, '\n').trim();
  if (description.length > 160 || description.split('\n').length > 2) {
    throw new Error('Use up to 2 lines and 160 characters for the bot description.');
  }
  return description;
}

export class BotManager {
  constructor({ sendEvent = () => {}, notifyImportantMessage = () => {} } = {}) {
    this.chatRunner = null;
    this.sendEvent = sendEvent;
    this.notifyImportantMessage = notifyImportantMessage;
    this.timer = null;
    this.activating = new Map();
    this.activationQueue = new Map();
    this.continueAfterRun = new Set();
    this.botSnoozeUntilRestart = new Set();
    this.schedulerSnoozeUntil = getBotSchedulerSnoozeUntil();
    this.schedulerSnoozeUntilRestart = false;
    // Per-bot cached file state and watcher disposers. The watcher keeps the cache current;
    // readers use the cache so a slow or missing file never blocks activation.
    this.botFiles = new Map();
    this.botFileWatchers = new Map();
  }

  attachChatRunner(chatRunner) {
    this.chatRunner = chatRunner;
  }

  async start() {
    if (this.timer) return;
    releaseStaleBotPriorityClaims();
    await this.migrateLegacyBots();
    for (const bot of listBots()) {
      await this.getBotFiles(bot);
      if (!bot.enabled || !bot.activeAssistantMessageId) continue;
      const resumed = await this.resumeInterruptedRun(bot);
      if (resumed) await this.chatRunner?.runs.get(bot.conversationId)?.preparation;
    }
    this.timer = setInterval(() => this.runSchedulerTick(), TICK_INTERVAL_MS);
    await this.runSchedulerTick({ resumed: true });
  }

  async runSchedulerTick(options) {
    if (!this.timer) return;
    try {
      await this.tick(options);
    } catch (error) {
      traceError('bots.tick-error', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.cancelProactiveRound();
    this.activationQueue.clear();
    this.continueAfterRun.clear();
    this.activating.clear();
    for (const dispose of this.botFileWatchers.values()) dispose();
    this.botFileWatchers.clear();
    this.botFiles.clear();
  }

  botFilePaths(bot) {
    const dataFolder = resolveBotDataFolder(bot);
    return {
      botMd: join(dataFolder, 'BOT.md'),
      memoryMd: join(dataFolder, 'MEMORY.md'),
      routines: join(dataFolder, ROUTINES_FILE),
    };
  }

  readBotFileState(bot) {
    const paths = this.botFilePaths(bot);
    const state = {};
    for (const [key, filePath] of Object.entries(paths)) {
      try {
        state[key] = { text: readWatchedFile(filePath), error: null };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error?.code !== 'ENOENT') traceError('bots.file-read-error', { bot_id: bot.id, file: key, error: message });
        state[key] = { text: null, error };
      }
    }
    return state;
  }

  async ensureBotFileWatchers(bot) {
    const { dataFolder } = await ensureBotFolders(bot);
    const paths = this.botFilePaths(bot);
    await writeIfMissing(join(dataFolder, ROUTINES_FILE), serializeRoutines(emptyRoutinesDocument()));
    await writeIfMissing(join(dataFolder, 'BOT.md'), WORK_FILES['BOT.md']);
    if (this.botFileWatchers.has(bot.id)) return;
    const disposeList = Object.values(paths).map((filePath) => watchFile(filePath, () => {
      // 2026-12-16: Listeners read the cache immediately, and disabled bots never reach the scheduler's file read.
      this.reloadBotFiles(bot);
      this.broadcast('bots:updated', { botId: bot.id });
    }));
    this.botFileWatchers.set(bot.id, () => disposeList.forEach((dispose) => dispose()));
  }

  async getBotFiles(bot) {
    await this.ensureBotFileWatchers(bot);
    return this.reloadBotFiles(bot);
  }

  reloadBotFiles(bot) {
    const state = this.readBotFileState(bot);
    const routines = state.routines.text === null
      ? { routines: [], errors: [] }
      : parseRoutinesFile(state.routines.text);
    const next = {
      instructions: state.botMd.text ?? '',
      instructionsError: state.botMd.error,
      memory: state.memoryMd.text ?? '',
      memoryError: state.memoryMd.error,
      routines: routines.routines,
      routinesErrors: [
        ...(state.routines.error ? [String(state.routines.error.message ?? state.routines.error)] : []),
        ...routines.errors,
      ],
    };
    // 2026-12-16: The watcher echoes editor saves. Proactive reviews use snapshot identity to detect real edits.
    const previous = this.botFiles.get(bot.id);
    if (isDeepStrictEqual(previous, next)) return previous;
    this.botFiles.set(bot.id, next);
    return next;
  }

  getBotRoutines(bot) {
    return this.botFiles.get(bot.id)?.routines ?? [];
  }

  // Replaces the routine list of one bot's routines.json. Validation happens before anything is
  // written, so an invalid routine leaves the previous file untouched. Unknown top-level fields and
  // per-routine fields the editor does not know are preserved, because the bot edits this file too.
  async saveBotRoutines(botId, routines, expectedRoutines) {
    const bot = getBot(botId);
    if (!bot) throw new Error('Bot not found.');
    if (!Array.isArray(routines)) throw new Error('routines must be an array.');
    await this.ensureBotFileWatchers(bot);
    const paths = this.botFilePaths(bot);
    const current = readWatchedFile(paths.routines);
    if (expectedRoutines !== undefined) {
      const original = parseRoutines({ routines: expectedRoutines });
      const saved = parseRoutinesFile(current);
      if (original.errors.length || saved.errors.length || JSON.stringify(original.routines) !== JSON.stringify(saved.routines)) {
        throw new Error('routines.json changed. Copy your edits and reopen Work before saving.');
      }
    }
    let document;
    try {
      document = JSON.parse(current);
    } catch {
      document = emptyRoutinesDocument();
    }
    if (typeof document !== 'object' || document === null || Array.isArray(document)) {
      document = emptyRoutinesDocument();
    }
    const previousById = new Map(
      (Array.isArray(document.routines) ? document.routines : []).map((routine) => [routine?.id, routine]),
    );
    const { routines: validated, errors } = parseRoutines({ version: 1, routines });
    if (errors.length > 0) throw new Error(errors.join('\n'));
    const knownKeys = new Set(['id', 'name', 'cron', 'prompt', 'enabled']);
    document = {
      ...document,
      version: 1,
      routines: routines.map((input, index) => {
        const previous = previousById.get(validated[index].id);
        const extra = {};
        for (const [key, value] of Object.entries(previous ?? {})) {
          if (!knownKeys.has(key)) extra[key] = value;
        }
        return { ...extra, ...validated[index] };
      }),
    };
    await replaceBotFile(paths.routines, serializeRoutines(document), current);
    const files = this.reloadBotFiles(bot);
    if (files.routinesErrors.length || JSON.stringify(files.routines) !== JSON.stringify(validated)) {
      throw new Error('Could not verify routines.json after saving.');
    }
    const currentBot = getBot(botId);
    if (currentBot) {
      const { state } = this.observeBotRoutines(currentBot, files.routines, new Date());
      setBotRoutineSchedule(botId, state);
    }
    this.broadcast('bots:updated', { botId });
    return this.describeBots().find((item) => item.id === botId) ?? null;
  }

  async saveBotInstructions(botId, instructions, expectedInstructions) {
    const bot = getBot(botId);
    if (!bot) throw new Error('Bot not found.');
    if (typeof instructions !== 'string') throw new Error('instructions must be a string.');
    await this.ensureBotFileWatchers(bot);
    const paths = this.botFilePaths(bot);
    await replaceBotFile(paths.botMd, instructions, expectedInstructions);
    const files = this.reloadBotFiles(bot);
    if (files.instructionsError || files.instructions !== instructions) {
      throw new Error('Could not verify BOT.md after saving.');
    }
    this.broadcast('bots:updated', { botId });
    return this.describeBots().find((item) => item.id === botId) ?? null;
  }

  observeBotRoutines(bot, routines, now, { resumed = false } = {}) {
    const settings = getBotSettings();
    return observeRoutineSchedule(routines, {
      state: getBotRoutineSchedule(bot.id),
      routineRuns: bot.routineRuns,
      windows: [settings.activationWindow, bot.activationWindow],
      now,
      catchUp: settings.catchUpMissedRoutines,
      maxTickGapMs: resumed ? 0 : TICK_INTERVAL_MS * 2,
      eligible: bot.enabled && bot.status !== 'paused'
        && !this.getSchedulerSnooze().active && !this.getBotSnooze(bot.id).active,
    });
  }

  // One-time move of the retired per-bot columns into files, before the first scheduler tick.
  // The marker file in the bot data folder makes it idempotent, so existing work logs are carried
  // into routines.json exactly once and never duplicated or lost.
  async migrateLegacyBots() {
    for (const bot of listBots()) {
      const { dataFolder } = await ensureBotFolders(bot);
      const markerPath = join(dataFolder, LEGACY_MIGRATION_MARKER);
      const alreadyMigrated = await stat(markerPath).then(() => true, (error) => error?.code !== 'ENOENT');
      const legacyInstructions = String(bot.legacy?.instructions ?? '').trim();
      const legacyWorkQueue = bot.legacy?.workQueue ?? [];
      if (alreadyMigrated) continue;
      try {
        if (legacyInstructions) {
          // A default template or an empty file may already exist if the bot was touched after the
          // update; only those are replaced, never instructions the user or the bot wrote themselves.
          const existing = this.readBotFileState(bot).botMd.text;
          if (existing === null || !existing.trim() || existing.trim() === WORK_FILES['BOT.md'].trim()) {
            await writeFile(join(dataFolder, 'BOT.md'), `${legacyInstructions}\n`, { encoding: 'utf8' });
          }
        }
        if (legacyWorkQueue.length > 0) {
          const previousText = this.readBotFileState(bot).routines.text;
          const document = previousText === null ? emptyRoutinesDocument() : JSON.parse(previousText);
          if (typeof document !== 'object' || document === null) throw new Error('routines.json is not an object.');
          if (!Array.isArray(document.routines)) document.routines = [];
          // Recreate the old round-robin focus as recurring routines. Each routine keeps the previous
          // activation period as its own interval, and the tasks are spread across both hours and
          // minutes inside that period (with a per-bot offset) so migrated routines and bots do not
          // collide on the same minute.
          const intervalMinutes = Math.max(1, bot.legacy?.activationPeriodMinutes ?? 10);
          let botHash = 0;
          for (const character of String(bot.id)) {
            botHash = (botHash * 31 + character.charCodeAt(0)) % 1_440;
          }
          const periodCron = (offsetMinutes) => {
            if (intervalMinutes === 1) return '* * * * *';
            if (intervalMinutes < 60) {
              const minuteOffset = (botHash + offsetMinutes) % intervalMinutes;
              return minuteOffset === 0
                ? `*/${intervalMinutes} * * * *`
                : `${minuteOffset}-59/${intervalMinutes} * * * *`;
            }
            if (intervalMinutes < 1_440) {
              const intervalHours = Math.min(23, Math.max(1, Math.floor(intervalMinutes / 60)));
              const periodMinutes = intervalHours * 60;
              const totalMinutes = (botHash + offsetMinutes) % periodMinutes;
              const hourOffset = Math.floor(totalMinutes / 60) % intervalHours;
              const minute = totalMinutes % 60;
              if (intervalHours === 1) return `${minute} * * * *`;
              return hourOffset === 0
                ? `${minute} */${intervalHours} * * *`
                : `${minute} ${hourOffset}-23/${intervalHours} * * *`;
            }
            const intervalDays = Math.min(31, Math.max(1, Math.floor(intervalMinutes / 1_440)));
            const totalMinutes = (botHash + offsetMinutes) % 1_440;
            const hour = Math.floor(totalMinutes / 60);
            const minute = totalMinutes % 60;
            if (intervalDays === 1) return `${minute} ${hour} * * *`;
            const dayOffset = 1 + (Math.floor((botHash + offsetMinutes) / 1_440) % intervalDays);
            return dayOffset === 1
              ? `${minute} ${hour} */${intervalDays} * *`
              : `${minute} ${hour} ${dayOffset}-31/${intervalDays} * *`;
          };
          const periodSpanMinutes = intervalMinutes < 60
            ? intervalMinutes
            : intervalMinutes < 1_440
              ? Math.min(23, Math.max(1, Math.floor(intervalMinutes / 60))) * 60
              : Math.min(31, Math.max(1, Math.floor(intervalMinutes / 1_440))) * 1_440;
          const stagger = Math.max(1, Math.floor(periodSpanMinutes / Math.max(1, legacyWorkQueue.length)));
          const existingIds = new Set(document.routines.map((routine) => routine?.id));
          legacyWorkQueue.forEach((task, index) => {
            let id = `legacy-${index + 1}`;
            while (existingIds.has(id)) id = `legacy-${index + 1}-${existingIds.size + 1}`;
            existingIds.add(id);
            document.routines.push({
              id,
              name: task.slice(0, MAX_ROUTINE_NAME_LENGTH),
              cron: periodCron(index * stagger),
              prompt: task,
            });
          });
          await writeFile(join(dataFolder, ROUTINES_FILE), serializeRoutines(document), { encoding: 'utf8' });
        }
        await writeIfMissing(markerPath, `${JSON.stringify({ migratedAt: new Date().toISOString() }, null, 2)}\n`);
        traceInfo('bots.legacy-migrated', {
          bot_id: bot.id,
          instructions_migrated: Boolean(legacyInstructions),
          work_queue_items: legacyWorkQueue.length,
        });
      } catch (error) {
        traceError('bots.legacy-migration-error', {
          bot_id: bot.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      this.botFiles.delete(bot.id);
    }
  }

  getSchedulerSnooze(now = Date.now()) {
    if (this.schedulerSnoozeUntilRestart) {
      return { active: true, mode: 'until-restart', until: null };
    }
    const until = new Date(this.schedulerSnoozeUntil ?? '').getTime();
    if (Number.isFinite(until) && until > now) {
      return { active: true, mode: 'until', until: this.schedulerSnoozeUntil };
    }
    if (this.schedulerSnoozeUntil) {
      this.schedulerSnoozeUntil = null;
      setBotSchedulerSnoozeUntil(null);
    }
    return { active: false, mode: null, until: null };
  }

  setSchedulerSnooze({ durationMinutes, untilRestart = false, reset = false } = {}) {
    if (reset === true) {
      this.schedulerSnoozeUntilRestart = false;
      this.schedulerSnoozeUntil = null;
      setBotSchedulerSnoozeUntil(null);
    } else if (untilRestart === true) {
      this.schedulerSnoozeUntilRestart = true;
      this.schedulerSnoozeUntil = null;
      setBotSchedulerSnoozeUntil(null);
    } else {
      const duration = Number(durationMinutes);
      if (!SNOOZE_DURATIONS_MINUTES.has(duration)) {
        throw new Error('Bot Snooze duration must be 60, 360, or 1440 minutes.');
      }
      const now = Date.now();
      const currentUntil = new Date(this.schedulerSnoozeUntil ?? '').getTime();
      const startsAt = !this.schedulerSnoozeUntilRestart
        && Number.isFinite(currentUntil)
        && currentUntil > now
        ? currentUntil
        : now;
      this.schedulerSnoozeUntilRestart = false;
      this.schedulerSnoozeUntil = new Date(startsAt + duration * 60_000).toISOString();
      setBotSchedulerSnoozeUntil(this.schedulerSnoozeUntil);
    }
    const snooze = this.getSchedulerSnooze();
    this.broadcast('bots:snooze', { snooze });
    return snooze;
  }

  getBotSnooze(botId, now = Date.now()) {
    const bot = getBot(botId);
    if (!bot) throw new Error('Bot not found.');
    if (this.botSnoozeUntilRestart.has(botId)) {
      return { active: true, mode: 'until-restart', until: null };
    }
    const until = new Date(bot.snoozeUntil ?? '').getTime();
    if (Number.isFinite(until) && until > now) {
      return { active: true, mode: 'until', until: bot.snoozeUntil };
    }
    if (bot.snoozeUntil) updateBotScheduler(botId, { snoozeUntil: 'clear' });
    return { active: false, mode: null, until: null };
  }

  setBotSnooze(botId, { durationMinutes, untilRestart = false, reset = false } = {}) {
    const bot = getBot(botId);
    if (!bot) throw new Error('Bot not found.');
    if (reset === true) {
      this.botSnoozeUntilRestart.delete(botId);
      updateBotScheduler(botId, { snoozeUntil: 'clear' });
    } else if (untilRestart === true) {
      this.botSnoozeUntilRestart.add(botId);
      updateBotScheduler(botId, { snoozeUntil: 'clear' });
    } else {
      const duration = Number(durationMinutes);
      if (!SNOOZE_DURATIONS_MINUTES.has(duration)) {
        throw new Error('Bot Snooze duration must be 60, 360, or 1440 minutes.');
      }
      const now = Date.now();
      const currentUntil = new Date(bot.snoozeUntil ?? '').getTime();
      const startsAt = !this.botSnoozeUntilRestart.has(botId)
        && Number.isFinite(currentUntil)
        && currentUntil > now
        ? currentUntil
        : now;
      this.botSnoozeUntilRestart.delete(botId);
      updateBotScheduler(botId, {
        snoozeUntil: new Date(startsAt + duration * 60_000).toISOString(),
      });
    }
    const snooze = this.getBotSnooze(botId);
    this.broadcast('bots:snooze', { botId, snooze });
    return snooze;
  }

  noteRunStarted(conversationId, assistantMessageId) {
    const bot = getBotByConversation(conversationId);
    if (!bot) return;
    updateBotScheduler(bot.id, { activeAssistantMessageId: assistantMessageId });
    this.broadcast('bots:updated');
  }

  noteRunFinished(conversationId, assistantMessageId) {
    const bot = getBotByConversation(conversationId);
    if (!bot || bot.activeAssistantMessageId !== assistantMessageId) return;
    updateBotScheduler(bot.id, { activeAssistantMessageId: null });
    if (!getMessage(assistantMessageId)?.stoppedByUser) this.continueAfterRun.add(bot.id);
    this.broadcast('bots:updated');
  }

  noteRunStopped(conversationId) {
    const bot = getBotByConversation(conversationId);
    if (!bot?.activeAssistantMessageId) return;
    updateBotScheduler(bot.id, { activeAssistantMessageId: null });
    this.broadcast('bots:updated');
  }

  ensureBotConversation(bot) {
    if (!bot || getConversation(bot.conversationId)) return bot;
    const conversation = createConversation({
      title: bot.name,
      model: bot.model,
      projectPath: resolveBotWorkingFolder(bot),
      conversationType: 'bot',
      titleStatus: 'generated',
    });
    setBotConversation(bot.id, conversation.id);
    updateBotScheduler(bot.id, { activeAssistantMessageId: null });
    traceInfo('bots.thread-recreated', {
      bot_id: bot.id,
      previous_thread_id: bot.conversationId,
      thread_id: conversation.id,
    });
    this.broadcast('bots:updated');
    return getBot(bot.id);
  }

  isBotBusy(bot) {
    if (bot.activeAssistantMessageId) return true;
    if (this.chatRunner?.semaphores?.waitSnapshot(bot.conversationId)) return true;
    for (const conversationId of this.chatRunner?.runs?.keys() ?? []) {
      for (
        let conversation = getConversation(conversationId);
        conversation;
        conversation = conversation.parentConversationId
          ? getConversation(conversation.parentConversationId)
          : null
      ) {
        if (conversation.id === bot.conversationId) return true;
      }
    }
    return false;
  }

  async resumeInterruptedRun(bot) {
    if (!getConversation(bot.conversationId)) {
      this.ensureBotConversation(bot);
      return false;
    }
    try {
      const assistantMessage = getMessage(bot.activeAssistantMessageId);
      const interruptedToolCalls = assistantMessage?.segments.filter((segment) => (
        segment.type === 'tool-call'
        && segment.status === 'running'
        && segment.resultText === undefined
      )) ?? [];
      if (interruptedToolCalls.length > 0) {
        updateMessage(assistantMessage.id, {
          segments: assistantMessage.segments.map((segment) => (
            interruptedToolCalls.includes(segment)
              ? {
                  ...segment,
                  status: 'error',
                  resultText: 'Tool execution was interrupted by the application restart. Its completion is unknown, so it was not retried automatically.',
                }
              : segment
          )),
        });
        traceInfo('bots.interrupted-tools-failed', {
          bot_id: bot.id,
          tool_count: interruptedToolCalls.length,
        });
      }
      const result = await this.chatRunner?.retry({
        conversationId: bot.conversationId,
        model: bot.model,
        assistantMessageId: bot.activeAssistantMessageId,
        resumeFromFailure: true,
        permissionMode: bot.permissionMode,
      });
      if (!result?.message && !result?.queued) {
        updateBotScheduler(bot.id, { activeAssistantMessageId: null });
        return false;
      }
      traceInfo('bots.run-resumed', { bot_id: bot.id });
      return true;
    } catch (error) {
      traceError('bots.run-resume-error', {
        bot_id: bot.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  broadcast(type, payload = {}) {
    this.sendEvent('bots:event', { type, ...payload });
  }

  describeBots(options) {
    const bots = listBots(options);
    return bots.map((bot) => {
      const workingFolder = resolveBotWorkingFolder(bot);
      const files = this.botFiles.get(bot.id);
      const routines = this.getBotRoutines(bot);
      return {
        ...bot,
        legacy: undefined,
        instructions: files?.instructions ?? '',
        effectiveExecutionMode: bot.executionMode ?? getBotSettings().executionMode,
        resolvedWorkingFolder: workingFolder,
        resolvedDataFolder: resolveBotDataFolder(bot),
        conversation: getConversation(bot.conversationId),
        running: Boolean(this.chatRunner?.runs?.has(bot.conversationId)),
        snooze: this.getBotSnooze(bot.id),
        queued: this.activationQueue.has(bot.id),
        priorityQueue: this.describePriorityQueue(bot.id),
        routines: files
          ? routines.map((routine) => ({
            ...routine,
            nextRunAt: routineNextRunAt(routine)?.toISOString() ?? null,
          }))
          : [],
        routinesErrors: files?.routinesErrors ?? [],
        instructionsError: files?.instructionsError
          ? String(files.instructionsError.message ?? files.instructionsError)
          : null,
        memoryError: files?.memoryError
          ? String(files.memoryError.message ?? files.memoryError)
          : null,
        scheduleState: this.isBotBusy(bot)
          ? 'working'
          : bot.enabled === false
            ? 'disabled'
            : !isWithinActivationWindow(getBotSettings().activationWindow, new Date())
              || !isWithinActivationWindow(bot.activationWindow, new Date())
              ? 'outside-window'
              : this.getSchedulerSnooze().active || this.getBotSnooze(bot.id).active
                ? 'sleep'
                : bot.status === 'paused'
                  ? 'sleep'
                  : this.activationQueue.has(bot.id)
                    ? 'queued'
                    : 'active',
        activationWindowDescription: describeActivationWindow(bot.activationWindow),
      };
    });
  }

  async listBotDataByBot(botId) {
    if (botId !== undefined && !getBot(botId)) throw new Error('Bot not found.');
    const bots = listBots().filter((bot) => botId === undefined || bot.id === botId);
    const loadOne = async (bot) => {
      try {
        const { dataFolder } = await ensureBotFolders(bot);
        const activity = await readActivityFile(dataFolder, { cached: true });
        return [bot.id, {
          activity,
          errors: { activity: null },
          error: null,
        }];
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return [bot.id, {
          activity: [],
          errors: { activity: message },
          error: `Activity: ${message}`,
        }];
      }
    };
    const limit = Math.max(1, availableParallelism());
    const results = new Array(bots.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, bots.length) }, async () => {
      while (next < bots.length) {
        const index = next;
        next += 1;
        results[index] = await loadOne(bots[index]);
      }
    });
    await Promise.all(workers);
    return Object.fromEntries(results);
  }

  async createBotFromConfig(config, initialFiles) {
    assertBotModelAllowed(config?.model);
    const name = String(config?.name ?? '').trim() || 'New bot';
    const description = normalizeBotDescription(config?.description);
    const botId = randomUUID();
    const workingFolder = config?.workingFolder?.trim()
      ? config.workingFolder.trim()
      : defaultWorkingFolder(botId);
    const preparedFiles = [];
    if (initialFiles !== undefined) {
      if (typeof initialFiles !== 'object' || initialFiles === null || Array.isArray(initialFiles)) {
        throw new Error('Initial bot files must be an object.');
      }
      const { instructions, memory, routines } = initialFiles;
      if (instructions !== undefined) {
        if (typeof instructions !== 'string') throw new Error('instructions must be a string.');
        preparedFiles.push(['BOT.md', instructions]);
      }
      if (memory !== undefined) {
        if (typeof memory !== 'string') throw new Error('memory must be a string.');
        preparedFiles.push(['MEMORY.md', memory]);
      }
      if (routines !== undefined) {
        if (!Array.isArray(routines)) throw new Error('routines must be an array.');
        const { routines: validated, errors } = parseRoutines({ version: 1, routines });
        if (errors.length > 0) throw new Error(errors.join('\n'));
        preparedFiles.push([ROUTINES_FILE, serializeRoutines({ version: 1, routines: validated })]);
      }
    }
    if (preparedFiles.length > 0) {
      for (const [fileName, contents] of preparedFiles) {
        if (Buffer.byteLength(contents, 'utf8') > 16 * 1024 * 1024) {
          throw new Error(`${fileName} must be no larger than 16 MiB.`);
        }
      }
      const dataFolder = resolveBotDataFolder({ id: botId, workingFolder });
      let createdFolder = false;
      try {
        await mkdir(dirname(dataFolder), { recursive: true });
        await mkdir(dataFolder);
        createdFolder = true;
        for (const [fileName, contents] of preparedFiles) {
          await writeFile(join(dataFolder, fileName), contents, { encoding: 'utf8', flag: 'wx' });
        }
      } catch (error) {
        if (createdFolder) await rm(dataFolder, { recursive: true, force: true });
        throw error;
      }
    }
    let conversation;
    let bot;
    try {
      conversation = createConversation({
        title: name,
        model: config.model,
        projectPath: workingFolder,
        conversationType: 'bot',
        titleStatus: 'generated',
      });
      bot = createBot({
        id: botId,
        conversationId: conversation.id,
        name,
        description,
        iconSeed: config?.iconSeed ?? randomUUID(),
        avatarShape: config?.avatarShape ?? null,
        avatarColor: config?.avatarColor ?? null,
        personality: config?.personality ?? null,
        workingFolder,
        model: config.model,
        reasoningEffort: config?.reasoningEffort ?? null,
        contextSize: config?.contextSize ?? null,
        executionMode: config?.executionMode ?? null,
        permissionMode: config?.permissionMode ?? 'approve_for_me',
        activationWindow: config?.activationWindow ?? {},
        priorityAutoContinue: config?.priorityAutoContinue ?? true,
        enabled: config?.enabled ?? true,
      });
      await this.getBotFiles(bot);
    } catch (error) {
      if (bot) deleteBot(bot.id);
      if (conversation) deleteConversation(conversation.id, { hard: true });
      if (preparedFiles.length > 0) {
        this.botFileWatchers.get(botId)?.();
        this.botFileWatchers.delete(botId);
        this.botFiles.delete(botId);
        await rm(resolveBotDataFolder({ id: botId, workingFolder }), { recursive: true, force: true });
      }
      throw error;
    }
    traceInfo('bots.created', { bot_id: bot.id, thread_id: conversation.id });
    this.broadcast('bots:updated');
    return getBot(bot.id);
  }

  async updateBotConfig(id, changes = {}) {
    const bot = getBot(id);
    if (!bot) throw new Error('Bot not found.');
    if (changes.model !== undefined) assertBotModelAllowed(changes.model);
    const updated = updateBot(id, {
      ...changes,
      description: changes.description === undefined ? undefined : normalizeBotDescription(changes.description),
    });
    if (changes.enabled === false) {
      this.activationQueue.delete(id);
      this.activating.delete(id);
    }
    if (changes.workingFolder !== undefined) {
      // The watchers track the old folder; rebuild them and reload the files from scratch.
      this.botFileWatchers.get(id)?.();
      this.botFileWatchers.delete(id);
      this.botFiles.delete(id);
      await this.getBotFiles(updated);
    }
    if (
      changes.workingFolder !== undefined
      || changes.model !== undefined
      || changes.name !== undefined
    ) {
      updateConversationProject(updated.conversationId, resolveBotWorkingFolder(updated));
      updateConversation(updated.conversationId, {
        ...(changes.model !== undefined ? { model: updated.model } : {}),
        ...(changes.name !== undefined ? { title: updated.name } : {}),
      });
    }
    this.broadcast('bots:updated');
    return getBot(id);
  }

  async deleteBotById(id) {
    const bot = getBot(id);
    if (!bot) throw new Error('Bot not found.');
    this.botSnoozeUntilRestart.delete(id);
    this.activationQueue.delete(id);
    this.activating.delete(id);
    this.botFileWatchers.get(id)?.();
    this.botFileWatchers.delete(id);
    this.botFiles.delete(id);
    deleteBot(id);
    deleteConversation(bot.conversationId);
    traceInfo('bots.deleted', { bot_id: id });
    this.broadcast('bots:updated');
    return true;
  }

  async clearBotThread(id) {
    this.activationQueue.delete(id);
    this.activating.delete(id);
    const bot = getBot(id);
    if (!bot) throw new Error('Bot not found.');
    const activeRun = this.chatRunner?.runs.get(bot.conversationId);
    this.chatRunner?.stop(bot.conversationId, { includeSubagents: true, stoppedByUser: true });
    if (activeRun) await Promise.allSettled([activeRun.completion]);
    updateBotScheduler(bot.id, { activeAssistantMessageId: null });
    const conversation = clearConversationMessages(bot.conversationId);
    clearBotImportantUnread(bot.conversationId);
    this.broadcast('bots:updated');
    return conversation;
  }

  async fullResetBot(id) {
    this.activationQueue.delete(id);
    this.activating.delete(id);
    const bot = getBot(id);
    if (!bot) throw new Error('Bot not found.');
    // The reset deletes the data folder; release its watchers first so Windows can remove it.
    this.botFileWatchers.get(id)?.();
    this.botFileWatchers.delete(id);
    this.botFiles.delete(id);
    const conversations = listAllConversations();
    const conversationIds = new Set([bot.conversationId]);
    let addedDescendant = true;
    while (addedDescendant) {
      addedDescendant = false;
      for (const conversation of conversations) {
        if (
          conversation.parentConversationId
          && conversationIds.has(conversation.parentConversationId)
          && !conversationIds.has(conversation.id)
        ) {
          conversationIds.add(conversation.id);
          addedDescendant = true;
        }
      }
    }

    const activeRuns = [...conversationIds].flatMap((conversationId) => {
      const run = this.chatRunner?.runs.get(conversationId);
      return run ? [run.completion] : [];
    });
    for (const conversationId of conversationIds) {
      this.chatRunner?.stop(conversationId, { stoppedByUser: true });
    }
    await Promise.allSettled(activeRuns);
    for (const conversationId of conversationIds) {
      this.chatRunner?.pausedQueues?.delete(conversationId);
      this.chatRunner?.continuationGenerations?.get(conversationId)?.controller.abort('full-reset');
      this.chatRunner?.continuationGenerations?.delete(conversationId);
      this.chatRunner?.pendingCompletionNotifications?.delete(conversationId);
    }
    for (const [approvalId, approval] of this.chatRunner?.pendingApprovals ?? []) {
      if (conversationIds.has(approval.conversationId)) {
        approval.finish(false);
        this.chatRunner.pendingApprovals.delete(approvalId);
      }
    }
    for (const [questionId, question] of this.chatRunner?.pendingQuestions ?? []) {
      if (conversationIds.has(question.conversationId)) {
        question.finish({ cancelled: true, answers: [] });
        this.chatRunner.pendingQuestions.delete(questionId);
      }
    }
    this.chatRunner?.removeConversationSemaphores?.([...conversationIds]);

    const workingFolder = resolveBotWorkingFolder(bot);
    const dataFolder = resolveBotDataFolder(bot);
    if (bot.workingFolder) {
      await rm(dataFolder, { recursive: true, force: true });
    } else {
      const mcpConfigPath = join(workingFolder, '.agents', 'bots', bot.id, 'mcpconfig.json');
      const mcpConfig = await readFile(mcpConfigPath).catch((error) => {
        if (error?.code === 'ENOENT') return null;
        throw error;
      });
      await rm(workingFolder, { recursive: true, force: true });
      if (mcpConfig) {
        await mkdir(join(workingFolder, '.agents', 'bots', bot.id), { recursive: true });
        await writeFile(mcpConfigPath, mcpConfig);
      }
    }

    updateBotScheduler(bot.id, {
      status: 'active',
      activeAssistantMessageId: null,
      snoozeUntil: 'clear',
      routineRuns: {},
      clearProactiveHistory: true,
    });
    setBotRoutineSchedule(bot.id, {});
    clearBotPriorityQueue(bot.id);
    this.continueAfterRun.delete(id);
    this.botSnoozeUntilRestart.delete(id);
    const conversation = clearConversationMessages(bot.conversationId, { resetState: true });
    clearBotImportantUnread(bot.conversationId);
    traceInfo('bots.full-reset', { bot_id: id });
    this.broadcast('bots:updated');
    return conversation;
  }

  noteUserInteraction(conversationId) {
    const bot = getBotByConversation(conversationId);
    if (!bot) return false;
    updateBotScheduler(bot.id, { status: 'active' });
    this.broadcast('bots:updated');
    return true;
  }

  async drainActivationQueue() {
    if (this.drainingActivations) return;
    this.drainingActivations = true;
    let queued = true;
    try {
      await this.continueQueues();
      queued = this.activationQueue.size > 0;
      for (const [botId, options] of this.activationQueue) {
        const bot = getBot(botId);
        const now = new Date();
        const blocked = options.proactive
          ? this.rejectProactiveSuggestion(botId, options.proactive, now, 'queue', bot)
          : !bot?.enabled || this.isBotBusy(bot);
        if (blocked) {
          this.activationQueue.delete(botId);
          continue;
        }
        if (this.getSchedulerSnooze().active || !isWithinActivationWindow(getBotSettings().activationWindow, now)) break;
        if (!options.proactive && (this.getBotSnooze(botId).active || !isWithinActivationWindow(bot.activationWindow, now))) {
          continue;
        }
        const running = listBots().filter((item) => (
          this.activating.has(item.id) || this.isBotBusy(item)
        )).length;
        if (running >= getBotSettings().maxConcurrentBots) break;
        if (options.observedRoutines) {
          const files = this.botFiles.get(botId);
          if (!files || (files.routines.length === 0 && files.routinesErrors.length > 0)) continue;
          const { due } = this.observeBotRoutines(bot, files.routines, now);
          const scheduledById = new Map(options.dueRoutines.map(({ routine, scheduledFor }) => [routine.id, scheduledFor]));
          options.dueRoutines = due.filter(({ routine, scheduledFor }) => scheduledById.get(routine.id) === scheduledFor);
          if (options.dueRoutines.length === 0) {
            this.activationQueue.delete(botId);
            continue;
          }
        }
        this.activationQueue.delete(botId);
        options.result = await this.activateBot(botId, { ...options, admitted: true });
      }
    } finally {
      this.drainingActivations = false;
      if (queued) this.broadcast('bots:updated');
    }
  }

  async tick(options) {
    if (this.schedulerTick) return this.schedulerTick;
    this.schedulerTick = this.tickSchedules(options);
    try {
      await this.schedulerTick;
    } finally {
      this.schedulerTick = null;
    }
  }

  async tickSchedules({ now = new Date(), resumed = false } = {}) {
    const bots = listBots();
    for (const bot of bots) {
      if (
        bot.enabled
        && bot.activeAssistantMessageId
        && !this.chatRunner?.runs?.has(bot.conversationId)
      ) {
        await this.resumeInterruptedRun(bot);
      }
    }
    await this.drainActivationQueue();
    const hadSnooze = Boolean(this.schedulerSnoozeUntil || this.schedulerSnoozeUntilRestart);
    const schedulerSnoozed = this.getSchedulerSnooze().active;
    if (hadSnooze && !schedulerSnoozed) this.broadcast('bots:snooze', { snooze: this.getSchedulerSnooze() });
    for (const bot of bots) {
      if (!bot.enabled) continue;
      const files = await this.getBotFiles(bot);
      const currentBot = getBot(bot.id);
      if (!currentBot?.enabled || (files.routines.length === 0 && files.routinesErrors.length > 0)) continue;
      if (currentBot.snoozeUntil || this.botSnoozeUntilRestart.has(bot.id)) {
        this.broadcast('bots:snooze', { botId: bot.id, snooze: this.getBotSnooze(bot.id) });
      }
      const { state, due } = this.observeBotRoutines(currentBot, files.routines, now, { resumed });
      setBotRoutineSchedule(bot.id, state);
      if (
        due.length === 0 || schedulerSnoozed || this.getBotSnooze(bot.id).active
        || currentBot.status === 'paused'
        || !isWithinActivationWindow(getBotSettings().activationWindow, now)
        || !isWithinActivationWindow(currentBot.activationWindow, now)
      ) continue;
      await this.activateBot(bot.id, { trigger: 'scheduler', dueRoutines: due, observedRoutines: true });
    }
    const scheduleSignature = this.describeBots().map((bot) => `${bot.id}:${bot.scheduleState}`).join('\n');
    if (this.scheduleSignature !== undefined && scheduleSignature !== this.scheduleSignature) {
      this.broadcast('bots:updated');
    }
    this.scheduleSignature = scheduleSignature;
    if (this.timer && !this.proactiveRound) {
      this.proactiveRound = this.runProactiveRound(now).finally(() => { this.proactiveRound = null; });
    }
  }

  cancelProactiveRound() {
    this.proactiveController?.abort();
    for (const [id, request] of this.activationQueue) {
      if (request.proactive) this.activationQueue.delete(id);
    }
  }

  proactiveBlocker(bot, now, proactive = null) {
    if (!bot?.enabled) return 'disabled';
    const files = this.botFiles.get(bot.id);
    if (proactive) {
      const settings = getBotSettings();
      if (proactive.signal.aborted || settings.proactiveActivations !== proactive.mode) return 'cancelled';
      if (now.getTime() >= proactive.expiresAt) return 'expired';
      if (this.getSchedulerSnooze().active) return 'global_snooze';
      if (!isWithinActivationWindow(settings.activationWindow, now)) return 'global_window';
      if (bot.updatedAt !== proactive.updatedAt) return 'bot_changed';
      if (files !== proactive.files) return 'files_invalidated';
    }
    if (!files || files.instructionsError || files.routinesErrors.length) return 'invalid_files';
    if (this.isBotBusy(bot)) return 'busy';
    if (listBotPriorityItems(bot.id).length) return 'priority';
    if (this.observeBotRoutines(bot, files.routines, now).due.length) return 'routine_due';
    if (proactive && getLatestMessage(bot.conversationId, { visibleOnly: true })?.id !== proactive.messageId) {
      return 'message_changed';
    }
    return null;
  }

  rejectProactiveSuggestion(botId, proactive, now, stage, bot = getBot(botId)) {
    let reason;
    if (stage === 'selection' && this.activationQueue.has(botId)) reason = 'already_queued';
    else if (stage === 'selection' && this.activating.has(botId)) reason = 'activating';
    else reason = this.proactiveBlocker(bot, now, proactive);
    if (!reason) return false;
    traceInfo('bots.proactive-rejected', { round_id: proactive.roundId, bot_id: botId, stage, reason });
    return true;
  }

  async runProactiveRound(now) {
    const roundId = now.getTime();
    const startedAt = Date.now();
    try {
      const { proactiveActivations: mode, activationWindow } = getBotSettings();
      const interval = PROACTIVE_INTERVAL_MS[mode];
      if (!interval || this.getSchedulerSnooze().active || !isWithinActivationWindow(activationWindow, now)) return;
      const last = getLastProactiveRoundAt();
      if (last !== null && now.getTime() - last < interval) return;
      const model = this.chatRunner.getPreferences().defaultModels?.auxiliary;
      if (!model?.modelId) return;
      const selection = this.chatRunner.registry.resolve(model.modelId);
      if (!selection) return;

      const candidates = new Map();
      const bots = [];
      for (const bot of listBots()) {
        if (this.activationQueue.has(bot.id) || this.activating.has(bot.id) || this.proactiveBlocker(bot, now)) continue;
        const latest = getLatestMessage(bot.conversationId, { visibleOnly: true });
        if (latest && (latest.role !== 'assistant' || latest.status !== 'completed' || latest.stoppedByUser)) continue;
        const files = this.botFiles.get(bot.id);
        candidates.set(bot.id, { updatedAt: bot.updatedAt, files, messageId: latest?.id });
        bots.push({
          id: bot.id,
          name: bot.name,
          instructions: files.instructions.slice(0, 4000),
          routines: files.routines.slice(0, 12).map((routine) => ({
            name: routine.name,
            cron: routine.cron,
            enabled: routine.enabled,
            prompt: routine.prompt.slice(0, 400),
            lastRunAt: bot.routineRuns[routine.id] ?? null,
            nextRunAt: routineNextRunAt(routine, now)?.toISOString() ?? null,
          })),
          lastActivationAt: bot.lastActivationAt,
          recentActivations: getBotProactiveHistory(bot.id),
          previousWork: getRecentTurnMessages(bot.conversationId, 6, { visibleOnly: true })
            .filter((message) => message.role === 'assistant' && message.status === 'completed'
              && !message.stoppedByUser && message.id !== latest?.id)
            .slice(-2)
            .map(({ content, updatedAt }) => ({ at: updatedAt, excerpt: content.slice(-600) })),
          lastWork: latest ? { at: latest.updatedAt, excerpt: latest.content.slice(-1200) } : null,
        });
      }
      if (!bots.length) return;

      const { signal } = this.proactiveController = new AbortController();
      // 2026-12-13: Count attempts, including empty or failed reviews, so ticks and restarts cannot cause a retry storm.
      setLastProactiveRoundAt(now.getTime());
      const round = { round_id: roundId, eligible_count: bots.length };
      traceInfo('bots.proactive-started', round);
      const { suggestions, reason } = await suggestBotActivations({
        selection, reasoningEffort: model.reasoningEffort, bots, now, signal,
      });
      signal.throwIfAborted();
      let queued = 0;
      for (const [id, suggestion] of suggestions) {
        const proactive = { ...candidates.get(id), ...suggestion, mode, signal, roundId, expiresAt: roundId + interval };
        const current = !this.rejectProactiveSuggestion(id, proactive, new Date(), 'selection');
        if (current) {
          this.activationQueue.set(id, { trigger: 'proactive', proactive });
          queued++;
        }
        traceInfo('bots.proactive-selected', {
          round_id: roundId, bot_id: id, reason: suggestion.reason, queued: current,
        });
      }
      traceInfo('bots.proactive-reviewed', {
        ...round,
        selected_count: suggestions.size,
        queued_count: queued,
        reason,
        duration_ms: Date.now() - startedAt,
      });
      if (queued) await this.drainActivationQueue();
    } catch (error) {
      const details = { round_id: roundId, duration_ms: Date.now() - startedAt };
      if (this.proactiveController?.signal.aborted) traceInfo('bots.proactive-cancelled', details);
      else traceError('bots.proactive-error', { ...details, type: error?.name });
    }
  }

  hasWaitingPriorityWork(botId) {
    return listBotPriorityItems(botId).some((item) => !item.claimed && item.kind !== 'activation');
  }

  describePriorityQueue(botId) {
    return listBotPriorityItems(botId).map(({ entries, ...item }) => ({
      ...item,
      messageCount: entries.length,
    }));
  }

  enqueuePriorityWork(bot, { sourceKey, kind, title, text, attachments = [], sourceMessageId = null }) {
    if (sourceMessageId && listBotPriorityItems(bot.id).some((item) => (
      item.entries.some((entry) => entry.sourceMessageId === sourceMessageId)
    ))) return null;
    const item = enqueueBotPriorityItem({
      botId: bot.id,
      sourceKey,
      kind,
      title,
      entry: {
        text,
        attachments,
        ...(sourceMessageId ? { sourceMessageId } : {}),
        receivedAt: new Date().toISOString(),
      },
    });
    traceInfo('bots.priority-enqueued', { bot_id: bot.id, queue_item_id: item.id, kind });
    this.broadcast('bots:updated');
    return item;
  }

  enqueueThreadMessage(conversationId, { sourceConversationId, kind, title, text, sourceMessageId }) {
    const bot = getBotByConversation(conversationId);
    if (!bot) return null;
    return this.enqueuePriorityWork(bot, {
      sourceKey: `thread:${sourceConversationId}`,
      kind,
      title,
      text,
      sourceMessageId,
    });
  }

  removePriorityItem(botId, itemId) {
    if (!getBot(botId)) throw new Error('Bot not found.');
    removeBotPriorityItem(botId, String(itemId ?? ''));
    this.broadcast('bots:updated');
    return this.describePriorityQueue(botId);
  }

  reorderPriorityQueue(botId, itemIds) {
    if (!getBot(botId)) throw new Error('Bot not found.');
    reorderBotPriorityQueue(botId, itemIds);
    this.broadcast('bots:updated');
    return this.describePriorityQueue(botId);
  }

  // Runs when bots become free: explicit activations start immediately and bypass admission;
  // after a finished run, waiting priority items are admitted next when auto-continuation is on.
  async continueQueues() {
    for (const bot of listBots()) {
      if (this.activating.has(bot.id) || this.isBotBusy(bot)) continue;
      const waiting = listBotPriorityItems(bot.id).filter((item) => !item.claimed);
      const continuing = this.continueAfterRun.delete(bot.id);
      if (waiting.some((item) => item.kind === 'activation')) {
        await this.activateBot(bot.id, { trigger: 'explicit', force: true, admitted: true });
      } else if (
        continuing
        && bot.enabled
        && bot.priorityAutoContinue
        && waiting.length > 0
        && !this.activationQueue.has(bot.id)
      ) {
        this.activationQueue.set(bot.id, { trigger: 'priority-continuation', chained: true });
      }
    }
  }

  selectActivation(bot, { chained = false, dueRoutines = null } = {}) {
    const waiting = listBotPriorityItems(bot.id).filter((item) => !item.claimed);
    const explicit = waiting.find((item) => item.kind === 'activation');
    const priority = waiting.filter((item) => item.kind !== 'activation');
    const due = dueRoutines ?? [];
    if (chained) return priority[0] ? { kind: 'priority', item: priority[0] } : null;
    // Priority work always outranks routines: a waiting priority item runs first and carries the
    // due routines in the same activation. An explicit activation reviews the bot's full scope.
    if (explicit) {
      if (priority.length > 0) return { kind: 'priority', item: priority[0], explicit, dueRoutines: due };
      return { kind: 'review', item: explicit, dueRoutines: due };
    }
    if (priority.length > 0) return { kind: 'priority', item: priority[0], dueRoutines: due };
    return due.length > 0 ? { kind: 'routine', dueRoutines: due } : null;
  }

  async activateBot(botId, {
    trigger = 'scheduler',
    force = false,
    admitted = false,
    chained = false,
    dueRoutines = null,
    observedRoutines = false,
    proactive = null,
  } = {}) {
    const bot = this.ensureBotConversation(getBot(botId));
    if (!bot) throw new Error('Bot not found.');
    if (force && !admitted) {
      enqueueBotPriorityItem({
        botId: bot.id,
        sourceKey: 'activation',
        kind: 'activation',
        title: '',
        front: true,
      });
      this.broadcast('bots:updated');
    }
    if (!bot.enabled && !force) return null;
    if (this.activating.has(bot.id)) return force ? { queued: true, reason: 'working' } : null;
    if (this.isBotBusy(bot)) {
      if (force) return { queued: true, reason: 'working' };
      const due = (dueRoutines ?? []).filter((entry) => !entry.recovered);
      const canQueueInChat = Boolean(
        this.chatRunner?.runs?.has(bot.conversationId)
        || this.chatRunner?.semaphores?.waitSnapshot(bot.conversationId),
      );
      if (due.length > 0 && canQueueInChat) {
        return this.enqueueRoutinesInChat(bot, due, { trigger });
      }
      // The pending occurrence remains in the observed schedule for the next tick.
      return null;
    }
    if (force) {
      this.activationQueue.delete(botId);
    } else if (!admitted) {
      if (!this.activationQueue.has(botId)) {
        this.activationQueue.set(botId, { trigger, chained, dueRoutines, observedRoutines });
      }
      const request = this.activationQueue.get(botId);
      await this.drainActivationQueue();
      return this.activationQueue.has(botId)
        ? { queued: true, reason: this.describeBots().find((item) => item.id === botId)?.scheduleState }
        : request.result ?? null;
    }
    const activation = {};
    this.activating.set(bot.id, activation);
    let claimedItem = null;
    let claimedExplicit = null;
    try {
      const folders = await ensureBotFolders(bot);
      if (proactive && this.rejectProactiveSuggestion(bot.id, proactive, new Date(), 'delivery')) return null;
      const selection = proactive ? { kind: 'proactive' } : this.selectActivation(bot, { chained, dueRoutines });
      if (!selection) return null;
      if (selection.item) {
        claimedItem = claimBotPriorityItem(selection.item.id, randomUUID());
        if (!claimedItem) return null;
      }
      if (selection.explicit) {
        claimedExplicit = claimBotPriorityItem(selection.explicit.id, randomUUID());
      }
      const due = (selection.dueRoutines ?? []).filter((entry) => selection.kind === 'routine' || !entry.recovered);
      const activationPrompt = [
        `<bot-activation at="${new Date().toISOString()}" kind="${selection.kind}" trigger="${trigger}"${claimedItem
          ? ` queue-item-id="${escapeMarkupText(claimedItem.id)}"`
          : ''}>`,
      ];
      if (selection.kind === 'routine') {
        for (const { routine, scheduledFor } of due) {
          activationPrompt.push(
            `<routine id="${escapeMarkupText(routine.id)}" name="${escapeMarkupText(routine.name).replaceAll('"', '&quot;')}" scheduled-for="${scheduledFor}">`,
            routine.prompt,
            '</routine>',
          );
        }
      }
      if (selection.kind === 'priority') {
        activationPrompt.push(
          `<priority-item kind="${escapeMarkupText(claimedItem.kind)}" title="${escapeMarkupText(claimedItem.title).replaceAll('"', '&quot;')}">`,
          ...claimedItem.entries.map((entry) => entry.text),
          '</priority-item>',
        );
      }
      if (proactive) {
        activationPrompt.push(`<proactive-suggestion>${escapeMarkupText(proactive.text)}</proactive-suggestion>`);
      }
      activationPrompt.push('</bot-activation>');
      if (this.activating.get(bot.id) !== activation || !getBot(bot.id)) return null;
      const boundaryMessageId = getLatestBoundaryMessageId(bot.conversationId);
      if (boundaryMessageId) {
        updateConversation(bot.conversationId, {
          checkpointMessageId: boundaryMessageId,
          contextCheckpoint: '',
          contextTokens: 0,
        });
      }
      await this.chatRunner?.send({
        conversationId: bot.conversationId,
        model: bot.model,
        reasoningEffort: bot.reasoningEffort,
        permissionMode: bot.permissionMode,
        text: activationPrompt.join('\n'),
        attachments: (claimedItem?.entries ?? []).flatMap((entry) => entry.attachments ?? []),
        fromAgent: true,
        project: { path: folders.workingFolder },
      });
      if (proactive) traceInfo('bots.proactive-activated', { round_id: proactive.roundId, bot_id: bot.id });
      if (claimedItem) completeBotPriorityItem(claimedItem.id);
      const activatedAt = new Date();
      const currentBot = getBot(bot.id);
      const routineRuns = { ...currentBot.routineRuns };
      for (const { routine } of due) {
        routineRuns[routine.id] = activatedAt.toISOString();
      }
      updateBotScheduler(bot.id, {
        status: proactive ? currentBot.status : 'active',
        lastActivationAt: activatedAt.toISOString(),
        proactiveActivation: proactive && {
          at: activatedAt.toISOString(),
          reason: proactive.reason,
          suggestion: proactive.text,
        },
        ...(due.length > 0 ? { routineRuns } : {}),
      });
      traceInfo('bots.activated', {
        bot_id: bot.id,
        trigger,
        kind: selection.kind,
        ...(due.length > 0 ? { routine_ids: due.map(({ routine }) => routine.id) } : {}),
        ...(claimedItem ? { queue_item_id: claimedItem.id, queue_item_kind: claimedItem.kind } : {}),
      });
      this.broadcast('bots:updated');
      return true;
    } catch (error) {
      traceError('bots.activation-error', {
        bot_id: bot.id,
        error: error instanceof Error ? error.message : String(error),
      });
      this.broadcast('bots:updated');
      return null;
    } finally {
      // Delivered items were already deleted; anything still claimed here was not delivered.
      // Failed explicit activations are dropped (the caller sees the failure); messages are kept.
      if (claimedItem && getBot(bot.id)) {
        if (claimedItem.kind === 'activation') completeBotPriorityItem(claimedItem.id);
        else releaseBotPriorityItem(claimedItem.id);
      }
      if (claimedExplicit) completeBotPriorityItem(claimedExplicit.id);
      if (this.activating.get(bot.id) === activation) this.activating.delete(bot.id);
    }
  }

  async enqueueRoutinesInChat(bot, due, { trigger = 'scheduler' } = {}) {
    const activation = {};
    this.activating.set(bot.id, activation);
    try {
      const folders = await ensureBotFolders(bot);
      const queuedIds = [];
      const queuedAt = new Date().toISOString();
      const routineRuns = { ...(getBot(bot.id)?.routineRuns ?? bot.routineRuns) };
      for (const { routine, scheduledFor } of due) {
        if (this.activating.get(bot.id) !== activation || !getBot(bot.id)) break;
        const text = [
          `<bot-activation at="${queuedAt}" kind="routine" trigger="${trigger}">`,
          `<routine id="${escapeMarkupText(routine.id)}" name="${escapeMarkupText(routine.name).replaceAll('"', '&quot;')}" scheduled-for="${scheduledFor}">`,
          routine.prompt,
          '</routine>',
          '</bot-activation>',
        ].join('\n');
        await this.chatRunner?.send({
          conversationId: bot.conversationId,
          model: bot.model,
          reasoningEffort: bot.reasoningEffort,
          permissionMode: bot.permissionMode,
          text,
          fromAgent: true,
          steer: false,
          project: { path: folders.workingFolder },
        });
        routineRuns[routine.id] = queuedAt;
        queuedIds.push(routine.id);
      }
      if (queuedIds.length === 0) return null;
      updateBotScheduler(bot.id, { status: 'active', routineRuns });
      traceInfo('bots.routines-queued', {
        bot_id: bot.id,
        trigger,
        routine_ids: queuedIds,
      });
      this.broadcast('bots:updated');
      return { queued: true, reason: 'working' };
    } catch (error) {
      traceError('bots.activation-error', {
        bot_id: bot.id,
        error: error instanceof Error ? error.message : String(error),
      });
      this.broadcast('bots:updated');
      return null;
    } finally {
      if (this.activating.get(bot.id) === activation) this.activating.delete(bot.id);
    }
  }

  getBotRuntimeContext(conversationId) {
    const bot = getBotByConversation(conversationId);
    if (!bot) return null;
    const workingFolder = resolveBotWorkingFolder(bot);
    const dataFolder = resolveBotDataFolder(bot);
    const tools = [
      {
        name: 'send_user_message',
        description: 'Send a chat message to the user. In Focused view this is the only way the user sees what you write: reasoning, tool calls, and text outside send_user_message and send_user_prompt are hidden. Each item is shown as its own chat bubble: text items render Markdown and should usually be one short sentence, like a real chat; file items show images, videos, and PDFs as previews and other files as attachments the user can open.',
        approval: 'never',
        canEditFile: false,
        canPerformDestructiveActions: false,
        inputSchema: {
          type: 'object',
          properties: {
            important: {
              type: 'boolean',
              default: false,
              description: 'Notify the user and keep this message counted in the bot conversation badge until the chat is viewed.',
            },
            content: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                properties: {
                  type: { type: 'string', enum: ['text', 'file'] },
                  text: { type: 'string', description: 'Markdown text of a text item.' },
                  file: { type: 'string', description: 'Absolute path of an existing file to attach.' },
                },
                required: ['type'],
                additionalProperties: false,
              },
            },
          },
          required: ['content'],
          additionalProperties: false,
        },
        execute: async ({ content, important = false }) => {
          if (typeof important !== 'boolean') throw new Error('important must be a boolean.');
          if (!Array.isArray(content) || content.length === 0) {
            throw new Error('content must be a non-empty array of text or file items.');
          }
          for (const item of content) {
            if (!['text', 'file'].includes(item?.type)) throw new Error('Each content item type must be text or file.');
            if (item.type === 'text' && !String(item.text ?? '').trim()) {
              throw new Error('Text items require non-empty text.');
            }
            if (item.type === 'file') {
              if (!isAbsolute(String(item.file ?? ''))) throw new Error('File items require an absolute path.');
              if (!(await stat(item.file).catch(() => null))?.isFile()) {
                throw new Error(`File not found: ${item.file}`);
              }
            }
          }
          if (important) {
            incrementBotImportantUnread(conversationId);
            this.broadcast('bots:updated');
            this.notifyImportantMessage({ bot: getBotByConversation(conversationId), content });
          }
          return userMessageDeliveredResult;
        },
      },
      {
        name: 'send_user_reaction',
            description: 'React with an emoji to one of the user\'s chat messages, like a reaction in a messaging app. Without quote it reacts to the latest user message; with quote, a short excerpt, it reacts to the closest earlier user message containing it. A new reaction replaces your previous one on that message. Use it when an emoji says enough, such as 👍 to acknowledge or 👀 when you start looking into something, instead of a text message saying the same.',
            approval: 'never',
            canEditFile: false,
            canPerformDestructiveActions: false,
            inputSchema: {
              type: 'object',
              properties: {
                emoji: { type: 'string', enum: Object.keys(reactionEmojis) },
                quote: { type: 'string', description: 'Optional short excerpt of the user message to react to.' },
              },
              required: ['emoji'],
              additionalProperties: false,
            },
            execute: async ({ emoji, quote = '' }) => {
              if (!Object.hasOwn(reactionEmojis, emoji)) {
                throw new Error(`emoji must be one of: ${Object.keys(reactionEmojis).join(' ')}`);
              }
              if (!getMessages(conversationId).some((message) => (
                message.role === 'user'
                && !message.fromAgent
                && !message.hidden
                && (!quote.trim() || quoteMatches(message.content, quote))
              ))) {
                throw new Error(quote.trim()
                  ? 'No user message contains that quote.'
                  : 'There is no user message to react to.');
              }
              return userReactionDeliveredResult;
            },
          },
          {
            ...taskTools.find((tool) => tool.name === 'ask_question'),
            name: 'send_user_prompt',
            description: 'Ask the user focused questions in the chat and wait for actual answers before continuing. Never infer or invent answers. single_choice shows radio buttons (one answer), multiple_choice shows checkboxes (any number of answers), and free_text shows a text box. Each option is a short label, optionally with a Markdown description that explains its consequence. The user can always type an "Other" answer for choice questions.',
          },
      {
        name: 'bot_semaphore_inspect',
        description: 'Inspect one application-wide semaphore, including every holder and the complete FIFO queue. Bot semaphore access is global and is not limited to this bot or threads it created.',
        approval: 'never',
        canEditFile: false,
        canPerformDestructiveActions: false,
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 200 },
          },
          required: ['name'],
          additionalProperties: false,
        },
        execute: async ({ name }) => {
          const semaphore = this.chatRunner?.semaphores.globalSnapshot()
            .find((item) => item.name === String(name).trim());
          if (!semaphore) throw new Error(`Semaphore "${String(name).trim()}" does not exist.`);
          return {
            ...semaphore,
            holders: semaphore.holders.map((holder) => ({
              ...holder,
              title: getConversation(holder.conversationId)?.title ?? 'Missing thread',
              running: Boolean(this.chatRunner?.runs.has(holder.conversationId)),
            })),
            queue: semaphore.queue.map((waiter) => ({
              ...waiter,
              title: getConversation(waiter.conversationId)?.title ?? 'Missing thread',
            })),
          };
        },
      },
      {
        name: 'bot_semaphore_release_thread',
        description: 'Release every permit held by one thread on a semaphore, then resume that thread with an explicit continuation message. This root-level operation may target any thread, not only threads created by this bot.',
        approval: 'never',
        canEditFile: false,
        canPerformDestructiveActions: true,
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 200 },
            threadId: { type: 'string', minLength: 1 },
          },
          required: ['name', 'threadId'],
          additionalProperties: false,
        },
        execute: ({ name, threadId }) => this.chatRunner.releaseSemaphoreHolder({
          name: String(name).trim(),
          conversationId: String(threadId).trim(),
        }),
      },
      {
        name: 'bot_semaphore_release_all',
        description: 'Stop every holder and queued thread associated with a named semaphore, then remove the semaphore without resuming any of those threads.',
        approval: 'never',
        canEditFile: false,
        canPerformDestructiveActions: true,
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 200 },
          },
          required: ['name'],
          additionalProperties: false,
        },
        execute: ({ name }) => this.chatRunner.releaseAllSemaphoreHolders(String(name).trim()),
      },
      {
        name: 'bot_activity_append',
        description: 'Write one material event to the activity diary. The diary has no automatic entries: record progress, discoveries, decisions, completions, and failures explicitly when they are material.',
        approval: 'never',
        canEditFile: false,
        canPerformDestructiveActions: false,
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Short label for the event.' },
            description: { type: 'string', description: 'Material detail about the event.' },
            category: { type: 'string', enum: [...BOT_ACTIVITY_CATEGORIES] },
          },
          required: ['title', 'description', 'category'],
          additionalProperties: false,
        },
        execute: async (input) => {
          await ensureBotFolders(bot);
          const entry = await appendBotActivity(dataFolder, input);
          this.broadcast('bots:work-state');
          return entry;
        },
      },
    ];
    return { bot, workingFolder, dataFolder, tools };
  }

  describeInvocationBot(conversationId) {
    const bot = getBotByConversation(conversationId);
    if (!bot) return null;
    const workingFolder = resolveBotWorkingFolder(bot);
    const dataFolder = resolveBotDataFolder(bot);
    return {
      id: bot.id,
      name: bot.name,
      workingFolder,
      dataFolder,
      workFiles: Object.keys(WORK_FILES),
      executionMode: bot.executionMode ?? getBotSettings().executionMode,
      permissionMode: bot.permissionMode,
      instructions: this.botFiles.get(bot.id)?.instructions ?? '',
      routines: this.getBotRoutines(bot),
      personality: bot.personality,
      contextSize: bot.contextSize,
      model: bot.model,
    };
  }
}
