/**
 * PageBar: page tabs, + Page, profile picker (+ add), Import / Export JSON,
 * "New page from dashboard…" (reads localStorage['wr_view'] without mutating
 * it) and Undo / Redo tied to History.canUndo / canRedo.
 *
 * In Run mode (setEditing(false)) only the page tabs remain; edit-only
 * controls are removed from the layout with the `hidden` attribute.
 *
 * Pure export makeUniquePageIds(page, doc) prevents imported pageFromDashboard
 * pages from reusing IDs already present in the surface document.
 */
import { pageFromDashboard } from './SurfaceStore.js';

export function isEditableTarget (target) {
	if (!target || typeof target !== 'object') return false;
	const tag = String(target.tagName || '').toUpperCase();
	if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
	if (target.isContentEditable === true) return true;
	return !!(target.closest && target.closest('input, textarea, select, [contenteditable="true"]'));
}

export function makeUniquePageIds (page, doc) {
	const used = new Set();
	for (const profile of (doc && doc.profiles) || []) {
		if (profile && profile.id) used.add(profile.id);
		for (const p of profile.pages || []) {
			if (p && p.id) used.add(p.id);
			for (const t of p.tiles || []) if (t && t.id) used.add(t.id);
		}
	}

	const unique = (base) => {
		let id = base;
		let n = 2;
		while (used.has(id)) { id = base + '-' + n; n += 1; }
		used.add(id);
		return id;
	};

	const out = { ...page, tiles: [] };
	out.id = unique(page.id || 'page');

	(page.tiles || []).forEach((tile, index) => {
		out.tiles.push({ ...tile, id: unique(tile.id || ('tile-' + (index + 1))) });
	});

	return out;
}

export function collectDashboardMeta (scenes, inputs) {
	const names = {};
	const kinds = {};
	const add = (list, kind) => {
		for (const item of Array.isArray(list) ? list : []) {
			if (!item) continue;
			const name = item.sceneName || item.inputName || item.name || '';
			const uuid = item.sceneUuid || item.inputUuid || item.uuid || '';
			const key = uuid || (kind + '-name:' + name);
			if (!key) continue;
			if (name) names[key] = name;
			kinds[key] = kind;
			if (!uuid && name) {
				names[kind + '-name:' + name] = name;
				kinds[kind + '-name:' + name] = kind;
			}
			if (uuid && name) {
				names[uuid] = name;
				kinds[uuid] = kind;
			}
		}
	};
	add(scenes, 'scene');
	add(inputs, 'input');
	return { names, kinds };
}

function el (doc, tag, attrs = {}, children = []) {
	const node = doc.createElement(tag);
	for (const [key, value] of Object.entries(attrs)) {
		if (value === undefined || value === null || value === false) continue;
		if (key === 'className') {
			node.className = value;
		} else if (key === 'text') {
			node.textContent = value;
		} else if (key === 'dataset') {
			Object.assign(node.dataset, value);
		} else if (key === 'on') {
			for (const [ev, fn] of Object.entries(value)) node.addEventListener(ev, fn);
		} else if (key === 'attrs') {
			for (const [a, v] of Object.entries(value)) {
				if (v !== false && v !== null && v !== undefined) node.setAttribute(a, v === true ? '' : String(v));
			}
		} else if (key in node && (typeof value !== 'string' || key === 'value')) {
			node[key] = value;
		} else {
			node.setAttribute(key, String(value));
		}
	}
	for (const child of Array.isArray(children) ? children : [children]) {
		if (child === null || child === undefined || child === false) continue;
		node.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child);
	}
	return node;
}

export class PageBar {
	constructor (opts = {}) {
		this.opts = opts;
		this.el = null;
		this.editing = !!opts.editing;
		this._dialog = null;
	}

	mount (el) {
		this.el = el;
		if (el) {
			el.classList.add('cb-pagebar');
			el.setAttribute('aria-label', 'Surface pages');
			this.render();
		}
		return this;
	}

	setEditing (editing) {
		this.editing = !!editing;
		this.render();
	}

	_history () {
		return this.opts.getHistory ? this.opts.getHistory() : this.opts.history;
	}

	_store () {
		return this.opts.store;
	}

	_toast (msg, level) {
		if (typeof this.opts.toast === 'function') this.opts.toast(msg, level || 'info');
	}

	_changed (opts = {}) {
		if (this.opts.onChange) this.opts.onChange(opts);
	}

	_doc () {
		return this.el ? this.el.ownerDocument : null;
	}

	_bindHistory (fn) {
		const history = this._history();
		if (!history) { fn(); return; }
		history.begin('Surface change');
		const result = fn();
		if (result === false) { history.cancel(); return result; }
		history.commit();
		return result;
	}

	render () {
		if (!this.el) return;
		const doc = this._doc();
		const rootEl = this.el;
		const store = this._store();
		const history = this._history();
		rootEl.textContent = '';

		const profile = store && store.activeProfile ? store.activeProfile() : null;
		const pages = store && store.pages ? store.pages() : [];
		const active = store && store.activePage ? store.activePage() : null;

		const tablist = el(doc, 'div', { className: 'cb-pagetabs', attrs: { role: 'tablist', 'aria-label': 'Pages' } });
		for (const page of pages) {
			const selected = active && page.id === active.id;
			const tab = el(doc, 'button', {
				type: 'button',
				className: 'cb-pagetab',
				text: page.name || 'Page',
				dataset: { pageId: page.id },
				attrs: { role: 'tab', 'aria-selected': selected ? 'true' : 'false', tabindex: selected ? '0' : '-1' },
				on: {
					click: () => {
						if (store.setActivePage(page.id)) {
							if (this.opts.onPageChange) this.opts.onPageChange(page.id);
							else this._changed({ pageId: page.id });
						}
					},
					keydown: (ev) => {
						if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
						ev.preventDefault();
						const idx = pages.findIndex((p) => p.id === page.id);
						const next = (idx + (ev.key === 'ArrowRight' ? 1 : -1) + pages.length) % pages.length;
						const target = pages[next];
						if (!target) return;
						if (store.setActivePage(target.id)) {
							if (this.opts.onPageChange) this.opts.onPageChange(target.id);
							else this._changed({ pageId: target.id });
							const focus = this.rootEl.querySelector('.cb-pagetab[data-page-id="' + target.id + '"]');
							if (focus) focus.focus();
						}
					},
				},
			});
			tablist.appendChild(tab);
		}
		rootEl.appendChild(tablist);

		const editOnly = (node) => {
			if (!this.editing) node.hidden = true;
			return node;
		};

		// + Page
		rootEl.appendChild(editOnly(el(doc, 'button', {
			type: 'button', className: 'cb-btn cb-pagebar__add', text: '+ Page',
			attrs: { title: 'Add a page' },
			on: {
				click: () => {
					this._bindHistory(() => {
						const existing = store.pages().length;
						const page = store.addPage('Page ' + (existing + 1));
						store.setActivePage(page.id);
						return page;
					});
					if (this.opts.onPageChange) this.opts.onPageChange(store.activePage() && store.activePage().id);
					else this._changed();
				},
			},
		})));

		// Profile picker
		const profileSelect = el(doc, 'select', { className: 'cb-input cb-profile', attrs: { 'aria-label': 'Profile' } });
		for (const p of store.profiles()) {
			const opt = el(doc, 'option', { value: p.id, text: p.name || p.id });
			if (profile && p.id === profile.id) opt.selected = true;
			profileSelect.appendChild(opt);
		}
		profileSelect.addEventListener('change', () => {
			if (store.setActiveProfile(profileSelect.value)) {
				const next = store.activePage();
				if (this.opts.onPageChange) this.opts.onPageChange(next && next.id);
				else this._changed();
			}
		});
		rootEl.appendChild(editOnly(el(doc, 'label', { className: 'cb-pagebar__profile-wrap' }, [
			el(doc, 'span', { className: 'cb-pagebar__profile-label', text: 'Profile' }),
			profileSelect,
		])));

		rootEl.appendChild(editOnly(el(doc, 'button', {
			type: 'button', className: 'cb-btn cb-btn--small cb-pagebar__profile-add', text: '+ Profile',
			attrs: { title: 'Add a profile' },
			on: {
				click: () => {
					this._bindHistory(() => {
						const p = store.addProfile('Profile ' + (store.profiles().length + 1));
						store.setActiveProfile(p.id);
						return p;
					});
					if (this.opts.onPageChange) this.opts.onPageChange(store.activePage() && store.activePage().id);
					else this._changed();
				},
			},
		})));

		// Dashboard import + JSON import/export
		rootEl.appendChild(editOnly(el(doc, 'button', {
			type: 'button', className: 'cb-btn cb-btn--small cb-pagebar__from-dash', text: 'New page from dashboard…',
			attrs: { title: 'Create a page from a dashboard saved in this browser (wr_view)' },
			on: { click: () => this._openDashboardDialog() },
		})));
		rootEl.appendChild(editOnly(el(doc, 'button', {
			type: 'button', className: 'cb-btn cb-btn--small cb-pagebar__import', text: 'Import',
			on: { click: () => this._openImportDialog() },
		})));
		rootEl.appendChild(editOnly(el(doc, 'button', {
			type: 'button', className: 'cb-btn cb-btn--small cb-pagebar__export', text: 'Export',
			on: { click: () => this._export() },
		})));

		const undoBtn = el(doc, 'button', {
			type: 'button', className: 'cb-btn cb-btn--small cb-pagebar__undo', text: '↶ Undo',
			attrs: { disabled: history && history.canUndo ? false : true, title: 'Undo (Ctrl+Z)' },
			on: { click: () => this._undo() },
		});
		const redoBtn = el(doc, 'button', {
			type: 'button', className: 'cb-btn cb-btn--small cb-pagebar__redo', text: '↷ Redo',
			attrs: { disabled: history && history.canRedo ? false : true, title: 'Redo (Ctrl+Shift+Z)' },
			on: { click: () => this._redo() },
		});
		rootEl.appendChild(editOnly(undoBtn));
		rootEl.appendChild(editOnly(redoBtn));
	}

	_undo () {
		if (this.opts.onUndo) { this.opts.onUndo(); return; }
		const history = this._history();
		if (history && history.undo()) this._changed();
	}

	_redo () {
		if (this.opts.onRedo) { this.opts.onRedo(); return; }
		const history = this._history();
		if (history && history.redo()) this._changed();
	}

	_closeDialog () {
		if (this._dialog && this._dialog.parentNode) this._dialog.parentNode.removeChild(this._dialog);
		this._dialog = null;
		this._dialogKeydown = null;
	}

	_openModal (title, buildBody, opts = {}) {
		const doc = this._doc();
		if (!doc) return null;
		this._closeDialog();

		const overlay = el(doc, 'div', { className: 'cb-modal-overlay' });
		const dialog = el(doc, 'div', {
			className: 'cb-modal cb-dialog',
			attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
		});
		const header = el(doc, 'h2', { className: 'cb-dialog__title', text: title });
		const body = el(doc, 'div', { className: 'cb-dialog__body' });
		const footer = el(doc, 'div', { className: 'cb-dialog__footer' });
		const cancel = el(doc, 'button', {
			type: 'button', className: 'cb-btn', text: opts.cancelLabel || 'Cancel',
			on: { click: () => this._closeDialog() },
		});
		footer.appendChild(cancel);
		dialog.appendChild(header);
		dialog.appendChild(body);
		dialog.appendChild(footer);
		overlay.appendChild(dialog);

		const previousFocus = doc.activeElement;
		this._dialog = overlay;
		this._dialogKeydown = (ev) => {
			if (ev.key === 'Escape') { ev.preventDefault(); this._closeDialog(); if (previousFocus && previousFocus.focus) previousFocus.focus(); }
		};
		doc.addEventListener('keydown', this._dialogKeydown);
		const cleanup = () => {
			if (this._dialogKeydown) doc.removeEventListener('keydown', this._dialogKeydown);
			this._dialogKeydown = null;
		};
		this._cleanupDialog = cleanup;

		overlay.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); this._closeDialog(); } });
		const host = this.opts.dialogHost || doc.body || this.el;
		host.appendChild(overlay);

		buildBody({ doc, body, footer, close: () => this._closeDialog() });
		const focusable = dialog.querySelector('input, textarea, select, button.cb-btn--primary');
		if (focusable && focusable.focus) focusable.focus();
		return { overlay, dialog, body, footer, close: () => this._closeDialog() };
	}

	_export () {
		const store = this._store();
		const json = store.exportJSON();
		const doc = this._doc();
		let downloaded = false;

		try {
			if (typeof Blob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
				const blob = new Blob([json], { type: 'application/json' });
				const url = URL.createObjectURL(blob);
				const a = doc.createElement('a');
				a.href = url;
				a.download = 'ctrlbox-surface.json';
				doc.body.appendChild(a);
				a.click();
				a.remove();
				setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* noop */ } }, 1000);
				downloaded = true;
			}
		} catch { downloaded = false; }

		if (!downloaded)
			this._openExportDialog(json);
		else
			this._toast('Exported ctrlbox-surface.json', 'success');
	}

	_openExportDialog (json) {
		this._openModal('Export surface JSON', ({ doc, body, footer, close }) => {
			const area = el(doc, 'textarea', { className: 'cb-input cb-textarea cb-dialog__json', attrs: { readonly: true, rows: 16, 'aria-label': 'Surface JSON' } });
			area.value = json;
			body.appendChild(el(doc, 'p', { className: 'cb-field__help', text: 'Download is unavailable in this browser; select and copy the JSON below.' }));
			body.appendChild(area);
			footer.appendChild(el(doc, 'button', {
				type: 'button', className: 'cb-btn cb-btn--primary', text: 'Close',
				on: { click: () => close() },
			}));
			area.focus();
			area.select();
		}, { cancelLabel: 'Dismiss' });
	}

	_openImportDialog () {
		const store = this._store();
		this._openModal('Import surface JSON', ({ doc, body, footer, close }) => {
			const status = el(doc, 'p', { className: 'cb-field__error', attrs: { role: 'alert' }, text: '' });
			const fileInput = el(doc, 'input', { type: 'file', className: 'cb-input cb-dialog__file', attrs: { accept: 'application/json,.json', 'aria-label': 'Choose a surface JSON file' } });
			const area = el(doc, 'textarea', { className: 'cb-input cb-textarea cb-dialog__json', attrs: { rows: 12, placeholder: '{ "v": 1, ... }', 'aria-label': 'Surface JSON to import' } });
			body.appendChild(el(doc, 'div', { className: 'cb-field' }, [
				el(doc, 'label', { className: 'cb-field__label', text: 'Load a .json file' }),
				fileInput,
			]));
			body.appendChild(el(doc, 'div', { className: 'cb-field' }, [
				el(doc, 'label', { className: 'cb-field__label', text: 'or paste JSON' }),
				area,
			]));
			body.appendChild(status);

			fileInput.addEventListener('change', async () => {
				const file = fileInput.files && fileInput.files[0];
				if (!file) return;
				try {
					let text;
					if (typeof file.text === 'function') text = await file.text();
					else if (typeof FileReader === 'function') text = await new Promise((resolve, reject) => {
						const fr = new FileReader();
						fr.onload = () => resolve(String(fr.result || ''));
						fr.onerror = () => reject(fr.error || new Error('read error'));
						fr.readAsText(file);
					});
					else throw new Error('File reading is not supported in this browser');
					area.value = text;
					status.textContent = '';
				} catch (err) {
					status.textContent = 'Could not read file: ' + (err && err.message ? err.message : 'unknown error');
				}
			});

			const doImport = () => {
				const text = area.value.trim();
				if (!text) { status.textContent = 'Choose a file or paste JSON first.'; area.focus(); return; }
				const history = this._history();
				if (history) history.begin('Import surface');
				try {
					store.importJSON(text);
				} catch (err) {
					if (history) history.cancel();
					status.textContent = err && err.message ? err.message : String(err);
					return;
				}
				if (history) history.commit();
				close();
				this._toast('Imported surface JSON', 'success');
				this._changed();
			};

			footer.appendChild(el(doc, 'button', {
				type: 'button', className: 'cb-btn cb-btn--primary cb-dialog__confirm', text: 'Import',
				on: { click: doImport },
			}));
		});
	}

	_readWrView () {
		let storage = this.opts.localStorage;
		if (!storage && typeof globalThis.localStorage !== 'undefined') {
			try { storage = globalThis.localStorage; } catch { storage = null; }
		}
		if (!storage || typeof storage.getItem !== 'function') return null;
		let raw = null;
		try { raw = storage.getItem('wr_view'); } catch { raw = null; }
		if (!raw) return null;
		try {
			const parsed = JSON.parse(raw);
			// Never mutate the stored document: pageFromDashboard clones/copies.
			return { raw, parsed };
		} catch { return null; }
	}

	_openDashboardDialog () {
		this._openModal('New page from dashboard', ({ doc, body, footer, close }) => {
			const read = this._readWrView();
			const data = read ? (read.parsed.data && typeof read.parsed.data === 'object' ? read.parsed.data : read.parsed) : null;
			const dashboards = data && Array.isArray(data.dashboards) ? data.dashboards : [];

			if (!read) {
				body.appendChild(el(doc, 'p', { className: 'cb-field__help', text: 'No dashboard list found in localStorage["wr_view"]. Create a dashboard in Remote view first.' }));
			} else if (dashboards.length === 0) {
				body.appendChild(el(doc, 'p', { className: 'cb-field__help', text: 'No dashboards found in wr_view. Create one in Remote view first.' }));
			}

			const dashSel = el(doc, 'select', { className: 'cb-input', attrs: { 'aria-label': 'Dashboard', disabled: dashboards.length === 0 ? true : false } });
			for (const dash of dashboards) {
				dashSel.appendChild(el(doc, 'option', { value: dash.id, text: (dash.name || dash.id) + ' (' + ((dash.items || []).length) + ' items)' }));
			}
			const nameInput = el(doc, 'input', { type: 'text', className: 'cb-input', value: dashboards[0] ? (dashboards[0].name || 'Dashboard') : '', attrs: { 'aria-label': 'New page name', placeholder: 'Page name' } });
			const status = el(doc, 'p', { className: 'cb-field__error', attrs: { role: 'alert' }, text: '' });

			dashSel.addEventListener('change', () => {
				const dash = dashboards.find((d) => d.id === dashSel.value);
				if (dash) nameInput.value = dash.name || 'Dashboard';
			});

			body.appendChild(el(doc, 'div', { className: 'cb-field' }, [
				el(doc, 'label', { className: 'cb-field__label', text: 'Dashboard' }),
				dashSel,
			]));
			body.appendChild(el(doc, 'div', { className: 'cb-field' }, [
				el(doc, 'label', { className: 'cb-field__label', text: 'Page name' }),
				nameInput,
			]));
			body.appendChild(el(doc, 'p', { className: 'cb-field__help', text: 'Reads localStorage["wr_view"] without changing it.' }));
			body.appendChild(status);

			const create = () => {
				if (!read) { status.textContent = 'No wr_view data available.'; return; }
				const dashId = dashSel.value;
				if (!dashId) { status.textContent = 'Choose a dashboard.'; return; }
				let meta = { names: {}, kinds: {} };
				try {
					const scenes = this.opts.getScenes ? this.opts.getScenes() : (this.opts.wrc && this.opts.wrc.scenes ? this.opts.wrc.scenes : []);
					const inputs = this.opts.getInputs ? this.opts.getInputs() : (this.opts.wrc && this.opts.wrc.inputs ? this.opts.wrc.inputs : []);
					meta = collectDashboardMeta(scenes, inputs);
				} catch { /* metadata optional */ }

				const store = this._store();
				const history = this._history();
				let page;
				try {
					page = pageFromDashboard(read.parsed, dashId, {
						name : nameInput.value.trim() || undefined,
						names: meta.names,
						kinds: meta.kinds,
					});
				} catch (err) {
					status.textContent = err && err.message ? err.message : String(err);
					return;
				}
				page = makeUniquePageIds(page, store.doc);

				if (history) history.begin('Page from dashboard');
				try {
					store.update((draft) => {
						const profile = (draft.profiles || []).find((p) => p.id === (store.activeProfile() && store.activeProfile().id)) || draft.profiles[0];
						if (!profile) throw new Error('No profile available');
						profile.pages.push(JSON.parse(JSON.stringify(page)));
						profile.activePage = page.id;
					});
				} catch (err) {
					if (history) history.cancel();
					status.textContent = err && err.message ? err.message : String(err);
					return;
				}
				if (history) history.commit();
				close();
				this._toast('Added page "' + page.name + '" with ' + page.tiles.length + ' tiles', 'success');
				if (this.opts.onPageChange) this.opts.onPageChange(page.id);
				else this._changed({ pageId: page.id });
			};

			footer.appendChild(el(doc, 'button', {
				type: 'button', className: 'cb-btn cb-btn--primary cb-dialog__confirm', text: 'Create page',
				attrs: { disabled: dashboards.length === 0 ? true : false },
				on: { click: create },
			}));
		});
	}

	destroy () {
		this._closeDialog();
		if (this._cleanupDialog) this._cleanupDialog();
		if (this.el) this.el.textContent = '';
		this.el = null;
	}
}

export default PageBar;
