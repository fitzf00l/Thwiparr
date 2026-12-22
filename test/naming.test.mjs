import test from 'node:test';
import assert from 'node:assert/strict';
import { folderParts, parseFolderTemplate } from '../src/naming.mjs';
import { hashPassword, verifyPassword } from '../src/auth.mjs';

test('default template files a book under author and title', () => {
  const parts = folderParts('{author}/{title}', { authors: ['Frank Herbert'], title: 'Dune' });
  assert.deepEqual(parts, ['Frank Herbert', 'Dune']);
});

test('template must end with the title folder', () => {
  assert.throws(() => parseFolderTemplate('{author}'), /folder_template_title/);
});

test('password hashes verify and reject the wrong password', () => {
  const stored = hashPassword('correct horse');
  assert.equal(verifyPassword('correct horse', stored), true);
  assert.equal(verifyPassword('wrong', stored), false);
});
