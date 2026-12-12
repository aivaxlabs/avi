import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(tmpdir(), '.avi', 'visualizations', `${new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '-')}-UTC`, 'bot-legacy-migration');
mkdirSync(root, { recursive: true });
process.env.USERPROFILE = mkdtempSync(join(root, 'profile-'));
const database = await import('../src/main/database.js');
const { BotManager } = await import('../src/main/bot-manager.js');
const { parseRoutinesFile } = await import('../src/main/bot-routines.js');
const { nextCronOccurrence } = await import('../src/shared/cron.js');

try {
  const manager = new BotManager();
  const created = await manager.createBotFromConfig({ name: 'Legacy bot', model: 'test:model' });
  // Recreate the pre-routines storage that migrateLegacyBots reads.
  writeFileSync(join(manager.botFilePaths(created).botMd), '');
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(join(process.env.USERPROFILE, '.aivax', 'aivax.sqlite'));
  sqlite.prepare('UPDATE bots SET instructions = ?, work_queue = ?, activation_period_minutes = ? WHERE id = ?')
    .run('Coordinate the release.', JSON.stringify(['Review releases', 'Triage failures', 'Update docs']), 120, created.id);
  sqlite.close();

  await manager.migrateLegacyBots();

  assert.equal(readFileSync(join(manager.botFilePaths(created).botMd), 'utf8'), 'Coordinate the release.\n', 'stored instructions move to BOT.md');
  const { routines, errors } = parseRoutinesFile(readFileSync(join(manager.botFilePaths(created).routines), 'utf8'));
  assert.deepEqual(errors, [], 'every migrated routine must produce a valid cron');
  assert.deepEqual(routines.map((routine) => routine.prompt), ['Review releases', 'Triage failures', 'Update docs'], 'no work log is lost');
  assert.equal(new Set(routines.map((routine) => routine.id)).size, 3, 'migrated routine ids are unique');
  assert.equal(new Set(routines.map((routine) => routine.cron)).size, 3, 'migrated routines are staggered');
  assert.ok(routines.every((routine) => routine.cron.split(' ')[1].endsWith('/2')), 'a 120-minute period becomes an every-2-hours schedule');
  const now = new Date(2026, 11, 10, 19, 30, 0);
  assert.equal(
    new Set(routines.map((routine) => nextCronOccurrence(routine.cron, now)?.getTime())).size,
    3,
    'every migrated routine gets a distinct next activation time',
  );

  // 4 tasks on a 4-hour (240 min) period must spread across distinct hours, not collide on one minute.
  const fourHourBot = await manager.createBotFromConfig({ name: 'Four hour bot', model: 'test:model' });
  const fourHourSqlite = new DatabaseSync(join(process.env.USERPROFILE, '.aivax', 'aivax.sqlite'));
  fourHourSqlite.prepare('UPDATE bots SET work_queue = ?, activation_period_minutes = ? WHERE id = ?')
    .run(JSON.stringify(['Task 1', 'Task 2', 'Task 3', 'Task 4']), 240, fourHourBot.id);
  fourHourSqlite.close();
  await manager.migrateLegacyBots();
  const fourHourRoutines = parseRoutinesFile(readFileSync(join(manager.botFilePaths(fourHourBot).routines), 'utf8')).routines;
  assert.equal(fourHourRoutines.length, 4);
  assert.equal(
    new Set(fourHourRoutines.map((routine) => nextCronOccurrence(routine.cron, now)?.getTime())).size,
    4,
    '4 routines migrated from a 240-minute period spread across 4 distinct hours',
  );

  // A second start must not duplicate anything.
  await manager.migrateLegacyBots();
  const again = parseRoutinesFile(readFileSync(join(manager.botFilePaths(created).routines), 'utf8'));
  assert.equal(again.routines.length, 3, 'the migration runs only once per bot');

  // A bot without legacy data still gets the marker, so it is never migrated later by accident.
  const fresh = await manager.createBotFromConfig({ name: 'Fresh bot', model: 'test:model' });
  await manager.migrateLegacyBots();
  assert.deepEqual(
    parseRoutinesFile(readFileSync(join(manager.botFilePaths(fresh).routines), 'utf8')).routines,
    [],
    'bots created after the change start with no routines',
  );

  // The editor writes through saveBotRoutines: validation first, unknown fields preserved.
  const freshDataFolder = manager.botFilePaths(fresh).routines.replace(/[\\/]routines\.json$/, '');
  writeFileSync(join(freshDataFolder, 'routines.json'), `${JSON.stringify({
    version: 1,
    owner: 'kept',
    routines: [{ id: 'triage', name: 'Triage', cron: '0 9 * * *', prompt: 'Old.', enabled: true, note: 'kept too' }],
  }, null, 2)}\n`, 'utf8');
  await assert.rejects(
    () => manager.saveBotRoutines(fresh.id, [{ id: 'broken', name: 'Broken', cron: 'nope', prompt: 'p' }]),
    /cron/,
    'an invalid routine is rejected before anything is written',
  );
  assert.equal(JSON.parse(readFileSync(join(freshDataFolder, 'routines.json'), 'utf8')).routines[0].prompt, 'Old.', 'a rejected save leaves the previous file untouched');
  const saved = await manager.saveBotRoutines(fresh.id, [{ id: 'triage', name: 'Triage', cron: '15 9 * * 1-5', prompt: 'New.', enabled: false }]);
  const written = JSON.parse(readFileSync(join(freshDataFolder, 'routines.json'), 'utf8'));
  assert.equal(written.owner, 'kept', 'unknown top-level fields are preserved');
  assert.deepEqual(written.routines[0], { note: 'kept too', id: 'triage', name: 'Triage', cron: '15 9 * * 1-5', prompt: 'New.', enabled: false }, 'unknown routine fields are preserved and edited fields updated');
  assert.equal(saved.routines.length, 1);
  assert.equal(saved.routines[0].cron, '15 9 * * 1-5');
  assert.equal(saved.routinesErrors.length, 0);
  assert.ok(!readFileSync(join(freshDataFolder, 'routines.json'), 'utf8').includes('.tmp-'));

  await assert.rejects(
    () => manager.saveBotInstructions(fresh.id, null),
    /instructions must be a string/,
    'non-string instructions are rejected',
  );
  const updatedInstructions = await manager.saveBotInstructions(fresh.id, '# Custom\n\nFollow these steps.\n');
  assert.equal(readFileSync(join(manager.botFilePaths(fresh).botMd), 'utf8'), '# Custom\n\nFollow these steps.\n');
  assert.equal(updatedInstructions.instructions, '# Custom\n\nFollow these steps.\n');

  manager.stop();
  console.log('Bot legacy migration tests passed.');
} finally {
  database.closeDatabase();
}
process.exit(0);
