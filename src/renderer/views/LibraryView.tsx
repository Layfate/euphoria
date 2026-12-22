import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { LibCollection, LibItem, Library } from '../../shared/types';
import { api, assetUrl } from '../api';
import { Icon } from '../components/icons';
import { typeInto } from '../components/TerminalPane';
import { Btn, Confirm, ContextMenu, Empty, Field, IconBtn, InlineRename, Modal, Toggle, type MenuEntry } from '../components/ui';
import { reportToast, setState, toast, useStore } from '../store';

const domain = (u?: string) => {
  try {
    return new URL(u!).hostname.replace(/^www\./, '');
  } catch {
    return u ?? '';
  }
};

export function LibraryView({ visible }: { visible: boolean }) {
  const [lib, setLib] = useState<Library | null>(null);
  const [colId, setColId] = useState<string | null>(null);
  const [query, setQ] = useState('');
  const q = useDeferredValue(query);
  const [tag, setTag] = useState<string | null>(null);
  const [adding, setAdding] = useState<'link' | 'note' | null>(null);
  const [editing, setEditing] = useState<LibItem | null>(null);
  const [newCol, setNewCol] = useState(false);
  const [editCol, setEditCol] = useState<LibCollection | null>(null);
  const [delCol, setDelCol] = useState<LibCollection | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null); // collection or item id
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [lightbox, setLightbox] = useState<LibItem | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const tabs = useStore((s) => s.tabs);
  const activeTab = useStore((s) => s.activeTab);

  const load = useCallback(async () => {
    const l = await api.library();
    setLib(l);
    setColId((cur) => (cur && l.collections.some((c) => c.id === cur) ? cur : l.collections[0]?.id ?? null));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const col = lib?.collections.find((c) => c.id === colId) ?? null;
  const tags = useMemo(() => [...new Set(col?.items.flatMap((i) => i.tags) ?? [])].sort(), [col]);
  const pinnedFirst = <T extends { pinned?: boolean }>(list: T[]) => [...list].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  const collections = pinnedFirst(lib?.collections ?? []);
  const items = pinnedFirst(
    (col?.items ?? []).filter(
      (i) => (!tag || i.tags.includes(tag)) && (!q || `${i.title} ${i.note ?? ''} ${i.url ?? ''} ${i.tags.join(' ')}`.toLowerCase().includes(q.toLowerCase())),
    ),
  );

  const run = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e: any) {
      toast(e.message, 'error');
    }
    load();
  };
  const renameCol = (c: LibCollection, name: string | null) => {
    setRenaming(null);
    if (name) run(api.updateCollection(c.id, { name }));
  };
  const renameItem = (c: LibCollection, it: LibItem, title: string | null) => {
    setRenaming(null);
    if (title) run(api.updateItem(c.id, it.id, { title }));
  };
  const openItem = (it: LibItem) => (it.type === 'image' ? setLightbox(it) : it.type === 'link' ? api.openExternal(it.url!) : setEditing(it));
  const deleteItem = (c: LibCollection, it: LibItem) => {
    run(api.deleteItem(c.id, it.id));
    toast(`Deleted “${it.title}”`, 'ok');
  };

  const colMenu = (e: React.MouseEvent, c: LibCollection) => {
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: 'Rename', icon: 'edit', hint: 'F2', onClick: () => { setColId(c.id); setRenaming(c.id); } },
        { label: 'Edit description…', icon: 'note', onClick: () => setEditCol(c) },
        { label: c.pinned ? 'Unpin' : 'Pin to top', icon: 'pin', onClick: () => run(api.updateCollection(c.id, { pinned: !c.pinned })) },
        { sep: true },
        { label: 'Delete…', icon: 'trash', danger: true, onClick: () => setDelCol(c) },
      ],
    });
  };
  const itemMenu = (e: React.MouseEvent, c: LibCollection, it: LibItem) => {
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: it.type === 'image' ? 'View' : it.type === 'link' ? 'Open link' : 'Open', icon: it.type === 'link' ? 'external' : 'eye', onClick: () => openItem(it) },
        { label: 'Rename', icon: 'edit', hint: 'F2', onClick: () => setRenaming(it.id) },
        { label: 'Edit details…', icon: 'note', onClick: () => setEditing(it) },
        { label: it.pinned ? 'Unpin' : 'Pin to top', icon: 'pin', onClick: () => run(api.updateItem(c.id, it.id, { pinned: !it.pinned })) },
        { sep: true },
        { label: 'Delete', icon: 'trash', danger: true, hint: 'Del', onClick: () => deleteItem(c, it) },
      ],
    });
  };

  // paste images while the library is open
  useEffect(() => {
    if (!visible || !col) return;
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.closest('.xterm'))) return;
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) {
        e.preventDefault();
        for (const f of files) {
          const r = new FileReader();
          r.onload = async () => {
            await api.addImageData(col.id, String(r.result), 'Pasted image');
            load();
          };
          r.readAsDataURL(f);
        }
        toast('Image added', 'ok');
        return;
      }
      const text = e.clipboardData?.getData('text') ?? '';
      if (/^https?:\/\/\S+$/.test(text.trim())) {
        e.preventDefault();
        api.addItem(col.id, { type: 'link', title: domain(text.trim()), url: text.trim(), tags: [] }).then(load);
        toast('Link added', 'ok');
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [visible, col, load]);

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (!col) return;
    const files = [...e.dataTransfer.files];
    if (files.length) {
      // the page gets the dropped files' bytes, not their paths: send each image as data
      const images = files.filter((f) => f.type.startsWith('image/'));
      let added = 0;
      for (const f of images) {
        try {
          await api.addImageData(col.id, await readDataUrl(f), f.name.replace(/\.[^.]+$/, '') || 'Image');
          added++;
        } catch {}
      }
      toast(added ? `Added ${added} image${added > 1 ? 's' : ''}` : 'Only image files can be dropped here', added ? 'ok' : 'error');
      load();
      return;
    }
    const url = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
    if (/^https?:\/\//.test(url)) {
      await api.addItem(col.id, { type: 'link', title: domain(url), url: url.trim(), tags: [] });
      load();
    }
  };

  const sendToTerminal = async () => {
    if (!col) return;
    const tab = tabs.find((t) => t.id === activeTab) ?? tabs[0];
    if (!tab) return toast('Open a terminal first', 'error');
    const paths = await api.refPaths(col.id);
    const links = col.items.filter((i) => i.type === 'link').map((i) => i.url);
    const text = [
      `Use my "${col.name}" UI references:`,
      ...paths.map((p) => `@${p.includes(' ') ? `"${p}"` : p}`),
      ...links,
    ].join(' ');
    typeInto(tab.id, text + ' ');
    setState({ view: 'terminals', activeTab: tab.id });
  };

  if (!lib) return null;

  return (
    <div className="lib" onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={(e) => e.currentTarget === e.target && setDragOver(false)} onDrop={onDrop}>
      <aside className="lib-cols">
        <div className="lib-cols-head">
          <span>Collections</span>
          <IconBtn icon="plus" title="New collection" onClick={() => setNewCol(true)} />
        </div>
        {collections.map((c) => (
          <div
            key={c.id}
            role="button"
            tabIndex={0}
            title="Double-click to rename · right-click for more"
            className={`lib-col${c.id === colId ? ' on' : ''}${c.pinned ? ' pinned' : ''}`}
            onClick={() => { if (c.id !== colId) { setColId(c.id); setTag(null); } }}
            onDoubleClick={() => setRenaming(c.id)}
            onContextMenu={(e) => colMenu(e, c)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setColId(c.id); setTag(null); }
              if (e.key === 'F2') setRenaming(c.id);
              if (e.key === 'Delete') setDelCol(c);
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={async (e) => {
            const itemId = e.dataTransfer.getData('application/x-eu-item');
            if (itemId && colId && c.id !== colId) {
              e.stopPropagation();
              await api.moveItem(colId, c.id, itemId);
              load();
            }
          }}>
            <div className="lib-col-thumb">
              {c.items.find((i) => i.type === 'image') ? <img src={assetUrl(c.items.find((i) => i.type === 'image')!.file!)} alt="" /> : <Icon name="images" size={14} />}
            </div>
            <div className="lib-col-text">
              {renaming === c.id ? (
                <InlineRename value={c.name} onDone={(v) => renameCol(c, v)} />
              ) : (
                <span className="lib-col-name">{c.name}</span>
              )}
              <span className="lib-col-meta">{c.items.length} items{c.claudeRef ? ' · Claude ref' : ''}</span>
            </div>
            {c.pinned && <Icon name="pin" size={12} className="pin-mark" />}
          </div>
        ))}
      </aside>

      <section className="lib-main">
        {!col ? (
          <Empty icon="images" title="UI Library">
            <p>Make a collection for each theme or style you're studying, then drop images and links into it.</p>
            <Btn kind="primary" icon="plus" onClick={() => setNewCol(true)}>New collection</Btn>
          </Empty>
        ) : (
          <>
            <div className="lib-head">
              <div className="lib-title">
                <h1>{col.name}</h1>
                {col.description && <p className="page-sub">{col.description}</p>}
              </div>
              <div className="page-actions">
                <IconBtn icon="pin" title={col.pinned ? 'Unpin' : 'Pin to top'} active={col.pinned} onClick={() => run(api.updateCollection(col.id, { pinned: !col.pinned }))} />
                <IconBtn icon="edit" title="Rename / describe" onClick={() => setEditCol(col)} />
                <IconBtn icon="trash" title="Delete collection" onClick={() => setDelCol(col)} />
              </div>
            </div>
            <div className="lib-ref">
              <Toggle
                on={col.claudeRef}
                onChange={async (v) => {
                  try {
                    const rep = await api.setRef(col.id, v);
                    if (v) toast(`“${col.name}” is now a skill every account can use (ui-ref-…)`, 'ok');
                    else reportToast(rep, 'Reference removed');
                    load();
                  } catch (e: any) {
                    toast(e.message, 'error');
                  }
                }}
                label="Use as Claude reference"
              />
              <span className="hint small">{col.claudeRef ? 'Written as a Hub skill and linked into every account. Updates when you change this collection.' : 'Turn on to give every agent a skill that lists these images, links and notes.'}</span>
              <span className="grow" />
              <Btn small kind="line" icon="send" onClick={sendToTerminal} title="Type @image paths into the active terminal (doesn't press Enter)">Send to terminal</Btn>
            </div>
            <div className="toolbar">
              <div className="search">
                <Icon name="search" size={13} />
                <input placeholder="Search this collection" value={query} onChange={(e) => setQ(e.target.value)} />
              </div>
              <div className="chips">
                {tags.map((t) => (
                  <button key={t} className={`chip${tag === t ? ' on' : ''}`} onClick={() => setTag(tag === t ? null : t)}>#{t}</button>
                ))}
              </div>
              <span className="grow" />
              <Btn small kind="line" icon="images" onClick={async () => { const f = await api.pickImages(); if (f.length) { await api.addImages(col.id, f); load(); } }}>Image</Btn>
              <Btn small kind="line" icon="link" onClick={() => setAdding('link')}>Link</Btn>
              <Btn small kind="line" icon="note" onClick={() => setAdding('note')}>Note</Btn>
            </div>
            {items.length === 0 ? (
              <div className="lib-drop-hint">
                <Icon name="upload" size={20} />
                <span>Drop images here, paste with Ctrl+V, or add a link.</span>
              </div>
            ) : (
              <div className="masonry">
                {items.map((it) => (
                  <ItemCard
                    key={it.id}
                    it={it}
                    renaming={renaming === it.id}
                    onOpen={() => openItem(it)}
                    onStartRename={() => setRenaming(it.id)}
                    onRename={(v) => renameItem(col, it, v)}
                    onMenu={(e) => itemMenu(e, col, it)}
                    onEdit={() => setEditing(it)}
                    onDelete={() => deleteItem(col, it)}
                  />
                ))}
              </div>
            )}
          </>
        )}
        {dragOver && col && <div className="drop-overlay"><Icon name="upload" size={28} /><span>Drop to add to “{col.name}”</span></div>}
      </section>

      {adding && col && <ItemModal kind={adding} onClose={() => setAdding(null)} onSave={async (v) => { await api.addItem(col.id, v); load(); }} />}
      {editing && col && <ItemModal kind={editing.type} item={editing} onClose={() => setEditing(null)} onSave={async (v) => { await api.updateItem(col.id, editing.id, v); load(); }} />}
      {newCol && <CollectionModal onClose={() => setNewCol(false)} onSave={async (n, d) => { const c = await api.addCollection(n, d); await load(); setColId(c.id); }} />}
      {editCol && <CollectionModal col={editCol} onClose={() => setEditCol(null)} onSave={async (n, d) => { await api.updateCollection(editCol.id, { name: n, description: d }); load(); }} />}
      {delCol && <Confirm title={`Delete “${delCol.name}”?`} danger confirm="Delete" body={`Its ${delCol.items.length} items and copied images are deleted${delCol.claudeRef ? ', and its Claude reference skill is removed' : ''}.`} onYes={async () => { await api.deleteCollection(delCol.id); load(); }} onClose={() => setDelCol(null)} />}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />}
      {lightbox && (
        <div className="lightbox" onClick={() => setLightbox(null)}>
          <img src={assetUrl(lightbox.file!)} alt={lightbox.title} />
          <div className="lightbox-cap">
            <b>{lightbox.title}</b>
            {lightbox.note && <span>{lightbox.note}</span>}
          </div>
        </div>
      )}
    </div>
  );
}

interface ItemCardProps {
  it: LibItem;
  renaming: boolean;
  onOpen: () => void;
  onStartRename: () => void;
  onRename: (v: string | null) => void;
  onMenu: (e: React.MouseEvent) => void;
  onEdit: () => void;
  onDelete: () => void;
}

function ItemCard({ it, renaming, onOpen, onStartRename, onRename, onMenu, onEdit, onDelete }: ItemCardProps) {
  // a single click opens, but waits briefly so a double-click can rename instead
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  return (
    <div className={`card card-${it.type}${it.pinned ? ' pinned' : ''}`} draggable={!renaming} onDragStart={(e) => e.dataTransfer.setData('application/x-eu-item', it.id)} onContextMenu={onMenu}>
      <div
        className="card-body"
        role="button"
        tabIndex={0}
        title="Double-click to rename · right-click for more"
        onClick={(e) => {
          if (renaming || e.detail > 1) return;
          clear();
          timer.current = setTimeout(() => { timer.current = null; onOpen(); }, 240);
        }}
        onDoubleClick={() => {
          clear();
          onStartRename();
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); }
          if (e.key === 'F2') onStartRename();
          if (e.key === 'Delete') onDelete();
        }}
      >
        {it.type === 'image' && <img src={assetUrl(it.file!)} alt={it.title} loading="lazy" />}
        {it.type === 'link' && (
          <div className="card-link">
            <Icon name="link" size={14} />
            <span className="card-domain">{domain(it.url)}</span>
            <Icon name="external" size={12} />
          </div>
        )}
        <div className="card-text">
          {renaming ? <InlineRename value={it.title} onDone={onRename} className="card-rename" /> : <div className="card-title">{it.pinned && <Icon name="pin" size={12} className="pin-mark" />}{it.title}</div>}
          {it.note && <div className="card-note">{it.note}</div>}
          {it.tags.length > 0 && <div className="card-tags">{it.tags.map((t) => <span key={t}>#{t}</span>)}</div>}
        </div>
      </div>
      <div className="card-actions">
        <IconBtn icon="edit" title="Edit" size={13} onClick={onEdit} />
        <IconBtn icon="trash" title="Delete" size={13} onClick={onDelete} />
      </div>
    </div>
  );
}

function ItemModal({ kind, item, onClose, onSave }: { kind: LibItem['type']; item?: LibItem; onClose: () => void; onSave: (v: Partial<LibItem>) => Promise<void> }) {
  const [title, setTitle] = useState(item?.title ?? '');
  const [url, setUrl] = useState(item?.url ?? '');
  const [note, setNote] = useState(item?.note ?? '');
  const [tags, setTags] = useState((item?.tags ?? []).join(', '));
  const save = async () => {
    if (kind === 'link' && !/^https?:\/\//.test(url.trim())) return toast('Links need to start with http(s)://', 'error');
    await onSave({ type: kind, title: title.trim() || (kind === 'link' ? domain(url) : 'Untitled'), url: kind === 'link' ? url.trim() : item?.url, note: note.trim() || undefined, tags: tags.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean) });
    onClose();
  };
  return (
    <Modal title={item ? 'Edit item' : kind === 'link' ? 'Add link' : 'Add note'} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" onClick={save}>Save</Btn></>}>
      {kind === 'link' && (
        <Field label="URL">
          <input className="input mono" value={url} onChange={(e) => setUrl(e.target.value)} autoFocus placeholder="https://" />
        </Field>
      )}
      <Field label="Title">
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus={kind !== 'link'} />
      </Field>
      <Field label="Notes" hint="What to study here: texture, motion, layout, type…">
        <textarea className="input" rows={4} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Field label="Tags" hint="comma separated">
        <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} />
      </Field>
    </Modal>
  );
}

function CollectionModal({ col, onClose, onSave }: { col?: LibCollection; onClose: () => void; onSave: (name: string, desc: string) => Promise<void> }) {
  const [name, setName] = useState(col?.name ?? '');
  const [desc, setDesc] = useState(col?.description ?? '');
  const save = async () => {
    if (!name.trim()) return;
    await onSave(name.trim(), desc.trim());
    onClose();
  };
  return (
    <Modal title={col ? 'Edit collection' : 'New collection'} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" onClick={save} disabled={!name.trim()}>Save</Btn></>}>
      <Field label="Name" hint="One theme or study topic, e.g. “Brutalist dashboards”">
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus onKeyDown={(e) => e.key === 'Enter' && save()} />
      </Field>
      <Field label="Description">
        <textarea className="input" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} />
      </Field>
    </Modal>
  );
}

function readDataUrl(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });
}
