// Library folder names: where an imported comic goes below the library root
import path from 'node:path';
import { cleanTitle, firstAuthor, fitBytes, safeName, UserError } from './util.mjs';

export const DEFAULT_FOLDER_TEMPLATE = '{series}/{title}';
const FORBIDDEN = /[\/\\:*?"<>|]+/g;
const MAX_BYTES = 180;
const TOKENS = ['author', 'title', 'series', 'year', 'isbn', 'issue', 'publisher', 'volume'];

export function parseFolderTemplate(template) {
  const src = String(template ?? '').trim() || DEFAULT_FOLDER_TEMPLATE;
  if (src.length > 200) throw new UserError('folder_template_long');
  if (/[\u0000-\u001f\u007f]/.test(src)) throw new UserError('folder_template_control');
  const folders = src.split('/').map((f) => f.trim()).filter(Boolean);
  if (!folders.length) throw new UserError('folder_template_empty');
  if (!/\{title\}/.test(folders[folders.length - 1])) throw new UserError('folder_template_title');
  for (const f of folders) {
    if (/^\.+$/.test(f)) throw new UserError('folder_template_dots');
    const unknown = [...f.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).filter((t) => !TOKENS.includes(t));
    if (unknown.length) throw new UserError('folder_template_unknown', { name: unknown[0] });
  }
  return folders;
}

export function folderValues(book) {
  const writer = firstAuthor((book.writers || book.authors || [])[0]);
  return {
    author: safeName(writer || 'Unknown'),
    title: safeName(cleanTitle(book.title) || book.title),
    series: safeName(book.series?.title || book.series || ''),
    year: String(book.year || '').slice(0, 4),
    isbn: String(book.isbn || '').replace(/[^\dXx]/g, ''),
    issue: safeName(book.issue || book.series?.seq || ''),
    publisher: safeName(book.publisher || ''),
    volume: safeName(book.volume || ''),
  };
}

export function folderParts(template, book) {
  const folders = Array.isArray(template) ? template : parseFolderTemplate(template);
  const values = folderValues(book);
  const names = folders.map((f) => {
    let name = f.replace(/\{(author|title|series|year|isbn|issue|publisher|volume)\}/g, (_, k) => values[k] || '');
    name = name.replace(FORBIDDEN, ' ').replace(/\s+/g, ' ').trim();
    name = fitBytes(name, MAX_BYTES);
    return name === '.' || name === '..' ? '_' : name;
  }).filter(Boolean);
  return names.length ? names : [values.title];
}

export function currentTemplate(settings) {
  try { return parseFolderTemplate(settings?.library?.folderTemplate || DEFAULT_FOLDER_TEMPLATE); }
  catch { return parseFolderTemplate(DEFAULT_FOLDER_TEMPLATE); }
}

export function libraryPath(root, names) {
  const dest = path.join(root, ...names);
  const base = path.resolve(root);
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  if (!path.resolve(dest).startsWith(prefix) && path.resolve(dest) !== base) throw new UserError('folder_template_outside');
  return dest;
}

export const PREVIEW_BOOKS = [
  { authors: ['Stan Lee'], writers: ['Stan Lee'], title: 'The Amazing Spider-Man #1', series: { title: 'The Amazing Spider-Man', seq: '1' }, issue: '1', publisher: 'Marvel', volume: '1963', year: 1963, isbn: '' },
  { authors: ['Brian K. Vaughan'], writers: ['Brian K. Vaughan'], title: 'Saga #1', series: { title: 'Saga', seq: '1' }, issue: '1', publisher: 'Image', volume: '2012', year: 2012, isbn: '' },
  { authors: ['Writer'], writers: ['Writer'], title: 'A Comic Without Series', series: null, year: '', isbn: '' },
];
