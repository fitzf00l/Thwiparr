import test from 'node:test';
import assert from 'node:assert/strict';
import { folderParts, parseFolderTemplate } from '../src/naming.mjs';
import { hashPassword, verifyPassword } from '../src/auth.mjs';

test('default template files a comic under series and title', () => {
  const parts = folderParts('{series}/{title}', { writers: ['Stan Lee'], title: 'The Amazing Spider-Man #1', series: { title: 'The Amazing Spider-Man' } });
  assert.deepEqual(parts, ['The Amazing Spider-Man', 'The Amazing Spider-Man #1']);
});

test('template can use issue and publisher tokens', () => {
  const parsed = parseFolderTemplate('{publisher}/{series}/{issue} {title}');
  const parts = folderParts(parsed, {
    title: 'Saga #1', series: { title: 'Saga' }, issue: '1', publisher: 'Image', writers: ['Brian K. Vaughan'],
  });
  assert.deepEqual(parts, ['Image', 'Saga', '1 Saga #1']);
});

test('template must end with the title folder', () => {
  assert.throws(() => parseFolderTemplate('{series}'), /folder_template_title/);
});

test('password hashes verify and reject the wrong password', () => {
  const stored = hashPassword('correct horse');
  assert.equal(verifyPassword('correct horse', stored), true);
  assert.equal(verifyPassword('wrong', stored), false);
});
