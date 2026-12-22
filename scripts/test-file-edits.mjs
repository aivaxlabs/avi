import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLIENT_TOOLS } from '../src/main/client-tools.js';
import {
  consolidateFileEdits,
  createFileEditDiff,
  createUndoPrompt,
} from '../src/renderer/lib/file-edits.js';

const testRoot = await mkdtemp(join(tmpdir(), 'avi-file-edits-'));
const writeFileTool = CLIENT_TOOLS.find((tool) => tool.name === 'write_file');

try {
  assert.ok(writeFileTool);
  const existingPath = join(testRoot, 'existing.txt');
  await writeFile(existingPath, 'one\ntwo\nthree', 'utf8');

  const changed = await writeFileTool.execute({
    filePath: existingPath,
    content: 'one\nchanged\nthree\nfour',
  });
  assert.equal(
    changed.output,
    `Wrote ${Buffer.byteLength('one\nchanged\nthree\nfour', 'utf8')} bytes to ${existingPath}.`,
  );
  assert.deepEqual(changed.fileChanges, [{
    filePath: existingPath,
    before: 'one\ntwo\nthree',
    after: 'one\nchanged\nthree\nfour',
  }]);
  assert.equal(await readFile(existingPath, 'utf8'), 'one\nchanged\nthree\nfour');

  const unchanged = await writeFileTool.execute({
    filePath: existingPath,
    content: 'one\nchanged\nthree\nfour',
  });
  assert.equal(unchanged.output, `File unchanged: ${existingPath}.`);
  assert.deepEqual(unchanged.fileChanges, []);

  const createdPath = join(testRoot, 'created.txt');
  const created = await writeFileTool.execute({
    filePath: createdPath,
    content: 'new file',
  });
  assert.equal(created.output, `Wrote 8 bytes to ${createdPath}.`);
  assert.equal(created.fileChanges[0].before, null);

  const nestedDirectory = join(testRoot, 'missing', 'nested');
  const nestedPath = join(nestedDirectory, 'deep.txt');
  const nested = await writeFileTool.execute({
    filePath: nestedPath,
    content: 'nested file',
  });
  assert.equal(
    nested.output,
    `Wrote 11 bytes to ${nestedPath}.\nCreated missing parent directories starting at ${join(testRoot, 'missing')}.`,
  );
  assert.equal(await readFile(nestedPath, 'utf8'), 'nested file');
  assert.equal(nested.fileChanges[0].before, null);

  const nestedAgain = await writeFileTool.execute({
    filePath: nestedPath,
    content: 'nested file',
  });
  assert.equal(nestedAgain.output, `File unchanged: ${nestedPath}.`);
  assert.deepEqual(nestedAgain.fileChanges, []);

  const edits = consolidateFileEdits([
    { edits: changed.fileChanges },
    { edits: [{ filePath: existingPath, before: 'ignored', after: 'one\nfinal\nthree' }] },
    { edits: created.fileChanges },
  ]);
  assert.equal(edits.length, 2);
  assert.deepEqual(edits[0], {
    filePath: existingPath,
    before: 'one\ntwo\nthree',
    after: 'one\nfinal\nthree',
    beforeLines: ['one', 'two', 'three'],
    afterLines: ['one', 'final', 'three'],
    beforeStartLine: 2,
    beforeEndLine: 2,
    afterStartLine: 2,
    afterEndLine: 2,
    additions: 1,
    deletions: 1,
  });
  assert.match(createUndoPrompt(edits), /existing\.txt \(original lines 2-2; current lines 2-2\)/);
  assert.match(createUndoPrompt(edits), /created\.txt \(file did not exist before this iteration/);

  const modifiedDiff = createFileEditDiff(edits[0]);
  assert.match(modifiedDiff, /--- a\/.*existing\.txt/);
  assert.match(modifiedDiff, /\+\+\+ b\/.*existing\.txt/);
  assert.match(modifiedDiff, /@@ -1,3 \+1,3 @@/);
  assert.match(modifiedDiff, /-two\n\+final/);

  const createdDiff = createFileEditDiff(edits[1]);
  assert.match(createdDiff, /--- \/dev\/null/);
  assert.match(createdDiff, /\+\+\+ b\/.*created\.txt/);
  assert.match(createdDiff, /@@ -0,0 \+1,1 @@/);
  assert.match(createdDiff, /\+new file/);

  const deletion = consolidateFileEdits([{ edits: [{
    filePath: existingPath,
    before: 'one\ntwo\nthree',
    after: 'one\nthree',
  }] }]);
  assert.match(createUndoPrompt(deletion), /current insertion point at line 2/);
  assert.equal(deletion[0].additions, 0);
  assert.match(createFileEditDiff(deletion[0]), /-two/);

  const emptiedDiff = createFileEditDiff({
    filePath: join(testRoot, 'emptied.txt'),
    before: 'content',
    after: '',
  });
  assert.match(emptiedDiff, /@@ -1,1 \+0,0 @@/);
  assert.match(emptiedDiff, /-content/);

  const separatedEdit = {
    filePath: join(testRoot, 'separated.txt'),
    before: Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n'),
    after: Array.from({ length: 20 }, (_, index) => (
      index === 1 || index === 18 ? `changed ${index + 1}` : `line ${index + 1}`
    )).join('\n'),
  };
  const [separated] = consolidateFileEdits([{ edits: [separatedEdit] }]);
  assert.equal(separated.additions, 2);
  assert.equal(separated.deletions, 2);
  assert.equal(createFileEditDiff(separated).match(/^@@ /gm)?.length, 2);

  const middle = Array.from({ length: 9992 }, (_, index) => `line ${index}`).join('\n');
  const before = `start\n${middle}\nend\n`;
  const after = `start\na\nb\nc\nd\n${middle}\ne\nf\ng\nh\nend\n`;
  const [insertions, removals] = consolidateFileEdits([{
    edits: [
      { filePath: existingPath, before, after },
      { filePath: createdPath, before: after, after: before },
    ],
  }]);
  assert.equal(insertions.additions, 8);
  assert.equal(insertions.deletions, 0);
  assert.equal(removals.additions, 0);
  assert.equal(removals.deletions, 8);
  assert.match(createUndoPrompt([insertions]), /original lines 2-9993; current lines 2-10001/);

  const [mixedEndings, newFile] = consolidateFileEdits([{
    edits: [
      { filePath: existingPath, before: 'one\r\ntwo\r\n', after: 'one\nadded\ntwo\n' },
      { filePath: createdPath, before: null, after: 'first\n\nlast\n' },
    ],
  }]);
  assert.equal(mixedEndings.additions, 1);
  assert.equal(mixedEndings.deletions, 0);
  assert.doesNotMatch(createFileEditDiff(mixedEndings), /^-(one|two)/m);
  assert.equal(newFile.additions, 3);

  assert.deepEqual(consolidateFileEdits([{
    edits: [
      { filePath: existingPath, before: 'before', after: 'middle' },
      { filePath: existingPath, before: 'middle', after: 'before' },
    ],
  }]), []);

  console.log('File edits tests passed.');
} finally {
  await rm(testRoot, { recursive: true, force: true });
}
process.exit(0);
