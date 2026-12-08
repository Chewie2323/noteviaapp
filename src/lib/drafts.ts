import { get, set, del } from 'idb-keyval';
import type { NotebookPage } from './types';

/**
 * Safety net for handwriting: if an autosave fails (no signal, server hiccup) the page is parked on this device, and put back
 * the next time the notebook is opened, so strokes are never lost just because the connection dropped.
 */
export type PageDraft = { at: number; patch: Pick<NotebookPage, 'objects' | 'audio' | 'template' | 'paper_size' | 'orientation'> };
const key = (pageId: string) => `nv:draft:page:${pageId}`;
/** `at` is when the writing was produced (not when the draft happened to be stored), so it can be compared with the page's saved `updated_at`. */
export const saveDraft = (pageId: string, patch: PageDraft['patch'], at = Date.now()) => set(key(pageId), { at, patch } as PageDraft).catch(() => {});
export const loadDraft = (pageId: string) => get<PageDraft>(key(pageId)).catch(() => undefined);
export const clearDraft = (pageId: string) => del(key(pageId)).catch(() => {});

/**
 * The same safety net for things that are not notebook pages (whiteboards, PDF annotations, ink over documents).
 * `data` is whatever the editor needs to put back; `at` follows the same rule as above (when the writing was produced).
 */
export type InkDraft<T> = { at: number; data: T };
const dkey = (k: string) => `nv:draft:${k}`;
export const saveInkDraft = <T,>(k: string, data: T, at = Date.now()) => set(dkey(k), { at, data } as InkDraft<T>).catch(() => {});
export const loadInkDraft = <T,>(k: string) => get<InkDraft<T>>(dkey(k)).catch(() => undefined);
export const clearInkDraft = (k: string) => del(dkey(k)).catch(() => {});
/** A draft is worth restoring only if it is strictly newer than the copy the server holds. */
export const draftIsNewer = (draftAt: number, serverUpdatedAt?: string | null) => draftAt > Date.parse(serverUpdatedAt || '');
