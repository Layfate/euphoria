import fs from 'node:fs';
import path from 'node:path';
import type { LibCollection, LibItem, Library } from '../shared/types';
import { newId, slugify } from './accounts';
import { HOME, HUB_SKILLS, LIBRARY, LIBRARY_ASSETS, readJson, writeJsonAtomic } from './store';

const FILE = path.join(LIBRARY, 'library.json');
const GENERATED = '.euphoria-generated';

const note = (title: string, n?: string, tags: string[] = []): LibItem => ({ id: newId(), type: 'note', title, note: n, tags, addedAt: Date.now() });

const SEEDS: { name: string; description: string; image?: string; items: LibItem[] }[] = [
  {
    name: 'Textures & grain',
    description: 'Effects that stop a UI from feeling flat (Tenbin-style).',
    image: 'euphoria-20261203172038.png',
    items: [
      note('Film grain', 'Fine, irregular black-and-white dots across the scene.', ['grain']),
      note('Stochastic noise', 'Random pixel intensity variations that create a gritty texture.', ['grain']),
      note('Volumetric lighting', 'The soft illuminated atmosphere behind the object.', ['light']),
      note('Particle dust', 'Larger floating dots surrounding the 3D object.', ['particles']),
      note('Dithering', 'Pixel-based shading and tonal transitions.', ['dither']),
    ],
  },
  {
    name: '22 backgrounds — less flat',
    description: 'Backgrounds that make designs less flat. Add an image or link to each one as you find examples.',
    image: 'euphoria-20261203171103.png',
    items: [
      'Felt texture', 'Fluted glass', 'Thermal gradients', 'Water ripples', 'Speckled graphite', 'Single-hue landscapes',
      'Blueprint grids', 'Halftone', 'Grainy gradients', 'Grass texture', 'Dithered images', 'Paper texture', 'Contour lines',
      'Cloud sky', 'Pixel mosaics', 'Lens distortion', 'Stippled gradients', 'Square-dot grids', 'Blurred photos',
      'Iridescent shapes', 'Impressionist paintings', 'ASCII and pixels',
    ].map((t) => note(t, undefined, ['background'])),
  },
  {
    name: '10 website effects — not AI slop',
    description: 'Website effects that do not feel like AI slop.',
    image: 'euphoria-20261203171309.png',
    items: [
      'Liquid cursor reveal', '3D page flythrough', 'Object click momentum', 'Particle disintegration', 'Genie scroll',
      '3D product flip', 'Hyperspace tunnel', 'Clip-path reveal', 'Cylinder carousel', 'Agentic build',
    ].map((t) => note(t, undefined, ['effect'])),
  },
];

let lib: Library;

export function loadLibrary(): Library {
  if (fs.existsSync(FILE)) {
    lib = readJson<Library>(FILE, { version: 1, collections: [] });
    return lib;
  }
  lib = { version: 1, collections: [] };
  const refDir = path.join(HOME, 'Documents', 'Amber', 'assets');
  for (const s of SEEDS) {
    const items = [...s.items];
    if (s.image) {
      const src = path.join(refDir, s.image);
      if (fs.existsSync(src)) {
        const file = `${newId()}${path.extname(src)}`;
        fs.copyFileSync(src, path.join(LIBRARY_ASSETS, file));
        items.unshift({ id: newId(), type: 'image', title: 'Reference list', file, tags: ['source'], addedAt: Date.now() });
      }
    }
    lib.collections.push({ id: newId(), name: s.name, description: s.description, items, claudeRef: false, createdAt: Date.now() });
  }
  saveLibrary();
  return lib;
}

export function getLibrary() {
  return lib;
}

function saveLibrary() {
  writeJsonAtomic(FILE, lib);
}

function col(id: string) {
  const c = lib.collections.find((x) => x.id === id);
  if (!c) throw new Error('Collection not found');
  return c;
}

export function addCollection(name: string, description = '') {
  const c: LibCollection = { id: newId(), name: name.trim() || 'Untitled', description, items: [], claudeRef: false, createdAt: Date.now() };
  lib.collections.push(c);
  saveLibrary();
  return c;
}

export function updateCollection(id: string, patch: Partial<Pick<LibCollection, 'name' | 'description' | 'pinned'>>) {
  const c = col(id);
  const oldSkill = c.claudeRef ? skillName(c) : null;
  Object.assign(c, patch);
  saveLibrary();
  if (c.claudeRef) {
    if (oldSkill && oldSkill !== skillName(c)) removeRefSkill(oldSkill);
    writeRefSkill(c);
  }
}

export function deleteCollection(id: string) {
  const c = col(id);
  if (c.claudeRef) removeRefSkill(skillName(c));
  const files = new Set(c.items.map((i) => i.file).filter(Boolean));
  lib.collections = lib.collections.filter((x) => x.id !== id);
  const stillUsed = new Set(lib.collections.flatMap((x) => x.items.map((i) => i.file)));
  for (const f of files) if (f && !stillUsed.has(f)) fs.rmSync(path.join(LIBRARY_ASSETS, f), { force: true });
  saveLibrary();
}

const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.bmp']);

export function addImages(collectionId: string, files: string[]) {
  const c = col(collectionId);
  const added: LibItem[] = [];
  for (const src of files) {
    const ext = path.extname(src).toLowerCase();
    if (!IMG_EXT.has(ext) || !fs.existsSync(src)) continue;
    const file = `${newId()}${ext}`;
    fs.copyFileSync(src, path.join(LIBRARY_ASSETS, file));
    const it: LibItem = { id: newId(), type: 'image', title: path.basename(src, ext), file, tags: [], addedAt: Date.now() };
    c.items.unshift(it);
    added.push(it);
  }
  saveLibrary();
  if (c.claudeRef) writeRefSkill(c);
  return added;
}

export function addImageData(collectionId: string, dataUrl: string, title = 'Pasted image') {
  const m = dataUrl.match(/^data:image\/(png|jpe?g|gif|webp|avif|bmp);base64,(.+)$/);
  if (!m) throw new Error('Not an image');
  const c = col(collectionId);
  const file = `${newId()}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  fs.writeFileSync(path.join(LIBRARY_ASSETS, file), Buffer.from(m[2], 'base64'));
  const it: LibItem = { id: newId(), type: 'image', title, file, tags: [], addedAt: Date.now() };
  c.items.unshift(it);
  saveLibrary();
  if (c.claudeRef) writeRefSkill(c);
  return it;
}

export function addItem(collectionId: string, item: Omit<LibItem, 'id' | 'addedAt'>) {
  const c = col(collectionId);
  const it: LibItem = { ...item, id: newId(), addedAt: Date.now(), tags: item.tags ?? [] };
  c.items.unshift(it);
  saveLibrary();
  if (c.claudeRef) writeRefSkill(c);
  return it;
}

export function updateItem(collectionId: string, itemId: string, patch: Partial<LibItem>) {
  const c = col(collectionId);
  const it = c.items.find((i) => i.id === itemId);
  if (!it) return;
  Object.assign(it, patch, { id: it.id });
  saveLibrary();
  if (c.claudeRef) writeRefSkill(c);
}

export function deleteItem(collectionId: string, itemId: string) {
  const c = col(collectionId);
  const it = c.items.find((i) => i.id === itemId);
  c.items = c.items.filter((i) => i.id !== itemId);
  if (it?.file && !lib.collections.some((x) => x.items.some((i) => i.file === it.file))) fs.rmSync(path.join(LIBRARY_ASSETS, it.file), { force: true });
  saveLibrary();
  if (c.claudeRef) writeRefSkill(c);
}

export function moveItem(fromId: string, toId: string, itemId: string) {
  const from = col(fromId);
  const to = col(toId);
  const it = from.items.find((i) => i.id === itemId);
  if (!it || from === to) return;
  from.items = from.items.filter((i) => i.id !== itemId);
  to.items.unshift(it);
  saveLibrary();
  if (from.claudeRef) writeRefSkill(from);
  if (to.claudeRef) writeRefSkill(to);
}

export function assetPath(file: string) {
  return path.join(LIBRARY_ASSETS, path.basename(file));
}

/* ---------- Claude reference skill ---------- */

export function skillName(c: LibCollection) {
  return `ui-ref-${slugify(c.name)}`;
}

export function refPaths(c: LibCollection) {
  return c.items.filter((i) => i.type === 'image' && i.file).map((i) => assetPath(i.file!));
}

function writeRefSkill(c: LibCollection) {
  const name = skillName(c);
  const dir = path.join(HUB_SKILLS, name);
  if (fs.existsSync(dir) && !fs.existsSync(path.join(dir, GENERATED))) throw new Error(`A hand-made skill called ${name} already exists.`);
  fs.mkdirSync(dir, { recursive: true });
  const imgs = c.items.filter((i) => i.type === 'image' && i.file);
  const links = c.items.filter((i) => i.type === 'link' && i.url);
  const notes = c.items.filter((i) => i.type === 'note');
  const tags = (i: LibItem) => (i.tags.length ? ` _(${i.tags.join(', ')})_` : '');
  const lines = [
    '---',
    `name: ${name}`,
    `description: UI reference library "${c.name.replace(/"/g, "'")}" from Euphoria (${imgs.length} images, ${links.length} links, ${notes.length} notes). Use when designing, styling or reviewing UI that should follow the "${c.name.replace(/"/g, "'")}" look; open the listed images to study them before writing UI code.`,
    '---',
    '',
    `# UI reference: ${c.name}`,
    '',
    c.description ? `${c.description}\n` : '',
    'This collection is curated by the user in Euphoria\'s UI Library. Before designing:',
    '1. Read every image below (they are local files) and note texture, palette, type, spacing and motion.',
    '2. Open the links when you need to see a live effect.',
    '3. Treat the notes as the vocabulary the user wants (match names like "film grain" or "fluted glass" exactly).',
    '',
  ];
  if (imgs.length) {
    lines.push('## Images', '');
    for (const i of imgs) lines.push(`- **${i.title}**${tags(i)}${i.note ? ` — ${i.note}` : ''}  \n  \`${assetPath(i.file!)}\``);
    lines.push('');
  }
  if (links.length) {
    lines.push('## Links', '');
    for (const i of links) lines.push(`- [${i.title || i.url}](${i.url})${tags(i)}${i.note ? ` — ${i.note}` : ''}`);
    lines.push('');
  }
  if (notes.length) {
    lines.push('## Techniques and notes', '');
    for (const i of notes) lines.push(`- **${i.title}**${tags(i)}${i.note ? ` — ${i.note}` : ''}`);
    lines.push('');
  }
  fs.writeFileSync(path.join(dir, 'SKILL.md'), lines.join('\n'));
  fs.writeFileSync(path.join(dir, GENERATED), `collection=${c.id}\n`);
}

function removeRefSkill(name: string) {
  const dir = path.join(HUB_SKILLS, name);
  if (!fs.existsSync(path.join(dir, GENERATED))) return;
  fs.rmSync(dir, { recursive: true, force: true });
}

export function setClaudeRef(id: string, on: boolean) {
  const c = col(id);
  if (on) writeRefSkill(c);
  else removeRefSkill(skillName(c));
  c.claudeRef = on;
  saveLibrary();
}

