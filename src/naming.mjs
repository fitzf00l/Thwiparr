// Library folder names: where an imported book goes below the ebook or audiobook root
import path from 'node:path';
import { cleanTitle, firstAuthor, fitBytes, safeName, UserError } from './util.mjs';

export const DEFAULT_FOLDER_TEMPLATE = '{author}/{title}';
const FORBIDDEN = /[\/\\:*?"<>|]+/g;
const MAX_BYTES = 180;

export function parseFolderTemplate(template) {
  const src = String(template ?? '').trim() || DEFAULT_FOLDER_TEMPLATE;
  if (src.length > 200) throw new UserError('folder_template_long');
  if (/[\u0000-\u001f\u007f]/.test(src)) throw new UserError('folder_template_control');
  const folders = src.split('/').map((f) => f.trim()).filter(Boolean);
  if (!folders.length) throw new UserError('folder_template_empty');
  if (!/\{title\}/.test(folders[folders.length - 1])) throw new UserError('folder_template_title');
  for (const f of folders) {
    if (/^\.+$/.test(f)) throw new UserError('folder_template_dots');
    const unknown = [...f.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).filter((t) => !['author', 'title', 'series', 'year', 'isbn'].includes(t));
    if (unknown.length) throw new UserError('folder_template_unknown', { name: unknown[0] });
  }
  return folders;
}

export function folderValues(book) {
  return {
    author: safeName(firstAuthor((book.authors || [])[0]) || 'Unknown'),
    title: safeName(cleanTitle(book.title) || book.title),
    series: safeName(book.series?.title || ''),
    year: String(book.year || '').slice(0, 4),
    isbn: String(book.isbn || '').replace(/[^\dXx]/g, ''),
  };
}

export function folderParts(template, book) {
  const folders = Array.isArray(template) ? template : parseFolderTemplate(template);
  const values = folderValues(book);
  const names = folders.map((f) => {
    let name = f.replace(/\{(author|title|series|year|isbn)\}/g, (_, k) => values[k] || '');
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
  { authors: ['Frank Herbert'], title: 'Dune', series: { title: 'Dune', seq: '1' }, year: 1965, isbn: '9780441172719' },
  { authors: ['Ursula K. Le Guin'], title: 'A Wizard of Earthsea', series: { title: 'Earthsea', seq: '1' }, year: 1968, isbn: '' },
  { authors: ['Jane Author'], title: 'A Book Without Series', series: null, year: '', isbn: '' },
];
