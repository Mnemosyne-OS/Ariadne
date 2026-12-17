/**
 * useAgentScan.test.tsx — what the scan asks the host for.
 *
 * The borrowed title (the summary of a task note's sidecar) is an Antigravity
 * thing. Asked of a Claude Code session, it cost three refused reads per
 * untitled session on every five-second pass.
 */
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { MnemoCartridgeSDK } from '../sdk/mnemo-sdk';
import type { CachedScanEntry } from '../lib/scanCache';

const idbStore = new Map<string, CachedScanEntry>();
vi.mock('../lib/scanCache', () => ({
  loadScanCache: () => Promise.resolve([...idbStore.values()]),
  putScanCache: (entries: CachedScanEntry[]) => {
    for (const e of entries) idbStore.set(e.key, e);
    return Promise.resolve();
  },
  deleteScanCacheKeys: (keys: string[]) => {
    for (const k of keys) idbStore.delete(k);
    return Promise.resolve();
  },
  deleteScanCacheSource: (sourceId: string) => {
    const prefix = `${sourceId}|`;
    for (const k of [...idbStore.keys()]) if (k.startsWith(prefix)) idbStore.delete(k);
    return Promise.resolve();
  },
  clearScanCache: () => { idbStore.clear(); return Promise.resolve(); },
}));

import { useAgentScan, type AgentScan } from './useAgentScan';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A Claude Code transcript with no `custom-title` line: an untitled session. */
const UNTITLED = JSON.stringify({
  type: 'user', timestamp: '2026-10-05T10:00:00.000Z', sessionId: 's1',
  cwd: '/repo', gitBranch: 'main', message: { role: 'user', content: 'hello' },
}) + '\n';

function fakeSdk() {
  const reads: string[] = [];
  const invoke = async (action: string, payload: { dirPath?: string; filePath?: string }) => {
    // The real bridge answers on a later tick; so does this one.
    await Promise.resolve();
    if (action === 'dialog.readDir') {
      if (payload.dirPath === '/root') {
        return { success: true, files: [
          { name: 's1.jsonl', path: '/root/s1.jsonl', isDirectory: false, sizeBytes: UNTITLED.length, mtime: 1 },
        ] };
      }
      return { success: true, files: [] };
    }
    if (action === 'dialog.readFile') {
      reads.push(payload.filePath ?? '');
      if (payload.filePath === '/root/s1.jsonl') return { success: true, content: UNTITLED };
      return { success: false, error: 'not found' };
    }
    return { success: false };
  };
  return { reads, sdk: { invoke } as unknown as MnemoCartridgeSDK };
}

let root: Root | null = null;
let el: HTMLDivElement | null = null;
const FOLDERS = { 'claude-code': '/root' };

function Host({ sdk }: { sdk: MnemoCartridgeSDK }) {
  useAgentScan(sdk, FOLDERS, 'error');
  return null;
}

beforeEach(() => {
  idbStore.clear();
});

afterEach(() => {
  vi.useRealTimers();
  if (root) act(() => { root!.unmount(); });
  el?.remove();
  root = null; el = null;
});

describe('useAgentScan', () => {
  it('never asks for a note sidecar on a source whose notes have none', async () => {
    const { reads, sdk } = fakeSdk();
    el = document.createElement('div');
    document.body.appendChild(el);
    root = createRoot(el);
    await act(async () => { root!.render(<Host sdk={sdk} />); await Promise.resolve(); });
    for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); });

    expect(reads).toContain('/root/s1.jsonl');
    expect(reads.filter(p => p.endsWith('.metadata.json'))).toEqual([]);
  });

  it('caches refused and empty sessions by fingerprint so older sessions are not starved', async () => {
    vi.useFakeTimers();
    // 12 oversized files (== MAX_SESSION_READS) + 1 empty file + 1 valid older session.
    // Previously, refused files were never marked seen, so every pass retried the
    // same 12 files and broke out of the loop before reaching s-old.jsonl.
    const files = [
      ...Array.from({ length: 12 }, (_, i) => ({
        name: `big-${i}.jsonl`, path: `/root/big-${i}.jsonl`,
        isDirectory: false, sizeBytes: 60_000_000, mtime: 100 - i,
      })),
      { name: 's-empty.jsonl', path: '/root/s-empty.jsonl', isDirectory: false, sizeBytes: 2, mtime: 50 },
      { name: 's-old.jsonl', path: '/root/s-old.jsonl', isDirectory: false, sizeBytes: UNTITLED.length, mtime: 10 },
    ];
    const reads: string[] = [];
    const invoke = async (action: string, payload: { dirPath?: string; filePath?: string }) => {
      await Promise.resolve();
      if (action === 'dialog.readDir') {
        return { success: true, files: payload.dirPath === '/root' ? files : [] };
      }
      if (action === 'dialog.readFile') {
        reads.push(payload.filePath ?? '');
        if (payload.filePath === '/root/s-old.jsonl') return { success: true, content: UNTITLED };
        if (payload.filePath === '/root/s-empty.jsonl') return { success: true, content: '' };
        return { success: false, error: 'File is too large (limit: 50MB)' };
      }
      return { success: false };
    };
    const sdk = { invoke } as unknown as MnemoCartridgeSDK;
    let latest: AgentScan | null = null;
    function Capture() {
      latest = useAgentScan(sdk, FOLDERS, 'error');
      return null;
    }

    el = document.createElement('div');
    document.body.appendChild(el);
    root = createRoot(el);
    await act(async () => { root!.render(<Capture />); await Promise.resolve(); });
    for (let i = 0; i < 30; i++) await act(async () => { await Promise.resolve(); });

    expect(latest!.data['claude-code']?.sessions).toHaveLength(0);
    expect(latest!.data['claude-code']?.stats?.unreadable).toBe(12);

    // Second pass after 5s: must skip the 12 refused files and reach s-old.jsonl.
    reads.length = 0;
    await act(async () => { vi.advanceTimersByTime(5000); await Promise.resolve(); });
    for (let i = 0; i < 30; i++) await act(async () => { await Promise.resolve(); });

    expect(reads).toContain('/root/s-empty.jsonl');
    expect(reads).toContain('/root/s-old.jsonl');
    expect(reads.some(p => p.includes('big-'))).toBe(false);
    expect(latest!.data['claude-code']?.sessions).toHaveLength(1);
    expect(latest!.data['claude-code']?.stats?.unreadable).toBe(12);
    expect(latest!.data['claude-code']?.stats?.refusal).toBe('File is too large (limit: 50MB)');

    // Third pass: s-empty.jsonl must also be skipped (not re-read every 5s).
    reads.length = 0;
    await act(async () => { vi.advanceTimersByTime(5000); await Promise.resolve(); });
    for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); });
    expect(reads).toEqual([]);
  });

  it('reuses persisted scan cache across remounts without re-reading unchanged files', async () => {
    const { reads, sdk } = fakeSdk();
    let latest: AgentScan | null = null;
    function Capture() {
      latest = useAgentScan(sdk, FOLDERS, 'error');
      return null;
    }

    // First launch: reads s1.jsonl and persists it.
    el = document.createElement('div');
    document.body.appendChild(el);
    root = createRoot(el);
    await act(async () => { root!.render(<Capture />); await Promise.resolve(); });
    for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); });

    expect(reads).toEqual(['/root/s1.jsonl']);
    expect(latest!.data['claude-code']?.sessions).toHaveLength(1);
    expect(idbStore.has('claude-code|/root/s1.jsonl')).toBe(true);

    // Simulate closing and reopening Ariadne.
    act(() => { root!.unmount(); });
    reads.length = 0;
    latest = null;
    root = createRoot(el);
    await act(async () => { root!.render(<Capture />); await Promise.resolve(); });
    for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); });

    expect(reads).toEqual([]);
    expect(latest!.data['claude-code']?.sessions).toHaveLength(1);
  });
});
