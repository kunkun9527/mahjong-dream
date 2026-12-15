import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDefaultProfile, loadProfile, saveProfile } from '../local/profile.mjs';

for (const permanent of [false, true]) {
  test(permanent ? 'a persistently locked file is tried only three times and the original profile is kept' : 'a briefly locked file still completes the save via atomic replacement', async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-save-retry-'));
    try {
      const profile = createDefaultProfile();
      await saveProfile(directory, profile);
      const file = path.join(directory, 'profile.json');
      const before = await fs.readFile(file, 'utf8');
      const rename = fs.rename.bind(fs);
      let attempts = 0;
      t.mock.method(fs, 'rename', async (...args) => {
        attempts++;
        assert.equal(await fs.readFile(file, 'utf8'), before);
        if (permanent || attempts < 3) throw Object.assign(new Error('mock file locked'), { code: 'EPERM' });
        return rename(...args);
      });
      profile.coins = 55;
      if (permanent) {
        await assert.rejects(saveProfile(directory, profile), { code: 'EPERM' });
        assert.equal(await fs.readFile(file, 'utf8'), before);
      } else {
        await saveProfile(directory, profile);
        assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).coins, 55);
      }
      assert.equal(attempts, 3);
      assert.deepEqual(await fs.readdir(directory), ['profile.json']);
    } finally {
      t.mock.restoreAll();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
}

test('corrupt profile recovery cannot select the default when preserving the original is denied', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-corrupt-profile-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'profile.json');
  const corrupt = '{incomplete save';
  await fs.writeFile(file, corrupt);
  const rename = t.mock.method(fs, 'rename', async () => {
    throw Object.assign(new Error('mock backup denied'), { code: 'EACCES' });
  });
  await assert.rejects(loadProfile(directory), { code: 'EACCES' });
  assert.equal(rename.mock.callCount(), 1);
  assert.equal(await fs.readFile(file, 'utf8'), corrupt);
  assert.deepEqual(await fs.readdir(directory), ['profile.json']);

  rename.mock.restore();
  const recovered = await loadProfile(directory);
  assert.deepEqual(recovered, createDefaultProfile());
  const [backup] = await fs.readdir(directory);
  assert.match(backup, /^profile\.corrupt-\d+\.json$/);
  assert.equal(await fs.readFile(path.join(directory, backup), 'utf8'), corrupt);
});
