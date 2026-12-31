import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { findProjectIconPath } from './icons.js';
import {
  listLocalDays,
  readLocalSnapshot,
  readHandoffNotes,
  formatLocalDay,
} from './context-collector.js';
import { loadUserSettings } from './settings.js';

const SCAN_CACHE_TTL_MS = 15_000;
const MAX_DISCOVERED_REPOS = 36;
const ACTIVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days -> illuminated
const EXPLORED_WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // 30 days -> explored; older -> fog of war

const DEFAULT_SCAN_CANDIDATES = ['Repo', 'Repos', 'Projects', 'Code', 'dev', 'workspace'];

const PROJECT_MARKERS = [
  '.git',
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'Cargo.toml',
  'go.mod',
  'Makefile',
  'README.md',
  'readme.md',
];

// Curated Civilization-inspired jewel & royal banner palette for empire borders
const CIV_PALETTE = [
  { primary: '#e8c468', fill: 'rgba(232, 196, 104, 0.22)', name: 'Imperial Gold' },
  { primary: '#38bdf8', fill: 'rgba(56, 189, 248, 0.20)', name: 'Azure Sea' },
  { primary: '#34d399', fill: 'rgba(52, 211, 153, 0.20)', name: 'Emerald Jade' },
  { primary: '#c084fc', fill: 'rgba(192, 132, 252, 0.20)', name: 'Royal Amethyst' },
  { primary: '#fb923c', fill: 'rgba(251, 146, 60, 0.20)', name: 'Sunburst Copper' },
  { primary: '#f472b6', fill: 'rgba(244, 114, 182, 0.20)', name: 'Byzantine Rose' },
  { primary: '#2dd4bf', fill: 'rgba(45, 212, 191, 0.20)', name: 'Aegean Teal' },
  { primary: '#a3e635', fill: 'rgba(163, 230, 53, 0.19)', name: 'Verdant Olive' },
  { primary: '#60a5fa', fill: 'rgba(96, 165, 250, 0.20)', name: 'Cobalt Crown' },
  { primary: '#facc15', fill: 'rgba(250, 204, 21, 0.20)', name: 'Solar Amber' },
];

const BIOME_BY_STACK = [
  { match: ['Swift', 'iOS', 'Xcode'], biome: 'coast' },
  { match: ['Python', 'ML/AI', 'Jupyter'], biome: 'mountain' },
  { match: ['Docker', 'Railway', 'Terraform', 'Rust'], biome: 'volcano' },
  { match: ['Next.js', 'React', 'Web', 'TypeScript'], biome: 'plains' },
  { match: ['Node.js', 'Go'], biome: 'forest' },
];

const FALLBACK_BIOMES = ['plains', 'forest', 'coast', 'mountain', 'desert', 'tundra'];

let scanCache = {
  ts: 0,
  key: '',
  projectsByPath: new Map(),
  projectsById: new Map(),
  scanDirs: [],
};

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function makeProjectId(workspacePath) {
  const base = path
    .basename(workspacePath)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'project';
  const digest = crypto.createHash('sha1').update(workspacePath).digest('hex').slice(0, 6);
  return `${base}-${digest}`;
}

export function canonicalizeDir(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return null;
  const expanded = dirPath.startsWith('~/')
    ? path.join(os.homedir(), dirPath.slice(2))
    : dirPath;
  const resolved = path.resolve(expanded);
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) return null;
    return fs.realpathSync(resolved);
  } catch {
    return null;
  }
}

export function resolveScanDirectories(customDirs = null) {
  const home = os.homedir();
  const configured = Array.isArray(customDirs) && customDirs.length > 0
    ? customDirs
    : loadUserSettings().projectScanDirs;

  const candidates =
    Array.isArray(configured) && configured.length > 0
      ? configured
      : DEFAULT_SCAN_CANDIDATES.map((d) => path.join(home, d));

  const seen = new Set();
  const dirs = [];
  for (const raw of candidates) {
    const real = canonicalizeDir(raw);
    if (!real || seen.has(real)) continue;
    seen.add(real);
    dirs.push(real);
  }
  return dirs;
}

function execGit(args, cwd, timeout = 3000) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, timeout, maxBuffer: 256 * 1024, shell: false },
      (err, stdout) => {
        if (err) return resolve(null);
        resolve(String(stdout || '').trim());
      }
    );
  });
}

function isProjectDirectory(dirPath) {
  for (const marker of PROJECT_MARKERS) {
    if (fs.existsSync(path.join(dirPath, marker))) return true;
  }
  try {
    const entries = fs.readdirSync(dirPath);
    return entries.some((e) => e.endsWith('.xcodeproj') || e.endsWith('.xcworkspace'));
  } catch {
    return false;
  }
}

function detectTechStack(dirPath) {
  const stack = new Set();
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath);
  } catch {
    return [];
  }
  const has = (name) => entries.includes(name);

  if (has('package.json')) {
    stack.add('Node.js');
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dirPath, 'package.json'), 'utf8'));
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.next) stack.add('Next.js');
      if (deps.react) stack.add('React');
      if (deps.typescript || has('tsconfig.json')) stack.add('TypeScript');
      if (deps['@supabase/supabase-js']) stack.add('Supabase');
      if (deps.tailwindcss) stack.add('Tailwind');
    } catch {}
  }
  if (has('tsconfig.json')) stack.add('TypeScript');
  if (has('pyproject.toml') || has('requirements.txt') || has('setup.py')) stack.add('Python');
  if (has('Cargo.toml')) stack.add('Rust');
  if (has('go.mod')) stack.add('Go');
  if (has('Dockerfile') || has('docker-compose.yml') || has('docker-compose.yaml')) stack.add('Docker');
  if (has('railway.json') || has('railway.toml') || has('railway-collector')) stack.add('Railway');
  if (
    has('Package.swift') ||
    has('ios') ||
    has('macos') ||
    entries.some((e) => e.endsWith('.xcodeproj') || e.endsWith('.swift'))
  ) {
    stack.add('Swift');
  }
  if (entries.some((e) => e.endsWith('.ipynb'))) stack.add('ML/AI');
  if (stack.size === 0 && (has('index.html') || has('public'))) stack.add('Web');

  return Array.from(stack).slice(0, 5);
}

function extractReadmeSummary(dirPath) {
  const candidates = ['README.md', 'readme.md', 'Readme.md'];
  for (const file of candidates) {
    const full = path.join(dirPath, file);
    if (!fs.existsSync(full)) continue;
    try {
      const raw = fs.readFileSync(full, 'utf8').slice(0, 4000);
      const lines = raw.split(/\r?\n/);
      let inCodeFence = false;
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('```')) {
          inCodeFence = !inCodeFence;
          continue;
        }
        if (inCodeFence || !trimmed) continue;
        // Skip headings, badges, HTML tags, tables, blockquotes that are pure badges
        if (
          trimmed.startsWith('#') ||
          trimmed.startsWith('![') ||
          trimmed.startsWith('[![') ||
          trimmed.startsWith('<') ||
          trimmed.startsWith('|') ||
          trimmed.startsWith('---') ||
          trimmed.startsWith('===')
        ) {
          continue;
        }
        const cleaned = trimmed
          .replace(/^>\s*/, '')
          .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
          .replace(/[*_`~]/g, '')
          .replace(/\s+/g, ' ')
          .trim();
        if (cleaned.length >= 24) {
          return cleaned.slice(0, 210);
        }
      }
    } catch {}
  }
  // Fallback to package.json description
  try {
    const pkgPath = path.join(dirPath, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (typeof pkg.description === 'string' && pkg.description.trim()) {
        return pkg.description.trim().slice(0, 210);
      }
    }
  } catch {}
  return '';
}

function getNotesPath() {
  const dir = process.env.INCONTROL_HOME || path.join(os.homedir(), '.incontrol');
  return path.join(dir, 'project-notes.json');
}

export function loadProjectNotes() {
  try {
    const p = getNotesPath();
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveProjectNextStep(workspacePath, nextStepText) {
  const real = canonicalizeDir(workspacePath) || path.resolve(String(workspacePath || ''));
  const notes = loadProjectNotes();
  const clean = String(nextStepText || '').trim().slice(0, 240);
  if (clean) {
    notes[real] = { nextStep: clean, updatedAt: Date.now() };
  } else {
    delete notes[real];
  }
  const p = getNotesPath();
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  fs.writeFileSync(p, JSON.stringify(notes, null, 2) + '\n', { mode: 0o600 });
  return notes[real] || null;
}

function cleanTodoText(raw) {
  return String(raw || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*`~]/g, '')
    .replace(/(^|\s)_+|_+(\s|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150);
}

export function extractOpenTodos(dirPath) {
  const files = ['ACTION_LOG.md', 'NEXT_STEPS.md', 'TODO.md', 'ROADMAP.md', 'PLAN.md', 'README.md'];
  const items = [];
  const seen = new Set();

  for (const fname of files) {
    const full = path.join(dirPath, fname);
    if (!fs.existsSync(full)) continue;
    try {
      const raw = fs.readFileSync(full, 'utf8').slice(0, 24_000);
      const regex = /^\s*[-*]\s*\[\s\]\s*(.+)$/gm;
      let m;
      while ((m = regex.exec(raw)) !== null) {
        const text = cleanTodoText(m[1]);
        if (text.length < 4) continue;
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          text,
          source: fname,
          highPriority: fname !== 'README.md',
        });
        if (items.length >= 6) return items;
      }
    } catch {}
  }
  return items;
}

function getDirMtimeMs(dirPath) {
  try {
    return fs.statSync(dirPath).mtimeMs || 0;
  } catch {
    return 0;
  }
}

async function inspectProjectTelemetry(workspacePath) {
  const id = makeProjectId(workspacePath);
  const name = path.basename(workspacePath);
  const parentLabel = path.basename(path.dirname(workspacePath));
  const techStack = detectTechStack(workspacePath);
  const readmeSummary = extractReadmeSummary(workspacePath);
  const openTodos = extractOpenTodos(workspacePath);
  const iconPath = findProjectIconPath(workspacePath);
  const hasGit = fs.existsSync(path.join(workspacePath, '.git'));
  const dirMtimeMs = getDirMtimeMs(workspacePath);

  let branch = '';
  let dirtyCount = 0;
  let dirtyFiles = [];
  let commits7d = 0;
  let commits30d = 0;
  let unpushedCommits = 0;
  let lastCommitAt = 0;
  let lastCommitMsg = '';
  let lastCommitAuthor = '';
  let recentCommits = [];

  if (hasGit) {
    const [branchOut, statusOut, log7Out, log30Out, unpushedOut, recentOut] = await Promise.all([
      execGit(['rev-parse', '--abbrev-ref', 'HEAD'], workspacePath),
      execGit(['status', '--porcelain'], workspacePath),
      execGit(['rev-list', '--count', '--since=7 days ago', 'HEAD'], workspacePath),
      execGit(['rev-list', '--count', '--since=30 days ago', 'HEAD'], workspacePath),
      execGit(['rev-list', '--count', '@{u}..HEAD'], workspacePath),
      execGit(['log', '-n', '5', '--format=%h%x1f%ct%x1f%an%x1f%s'], workspacePath),
    ]);

    branch = branchOut || '';
    if (statusOut) {
      const lines = statusOut.split('\n').filter(Boolean);
      dirtyCount = lines.length;
      dirtyFiles = lines.slice(0, 8).map((l) => l.trim());
    }
    commits7d = Number.parseInt(log7Out || '0', 10) || 0;
    commits30d = Number.parseInt(log30Out || '0', 10) || 0;
    unpushedCommits = Number.parseInt(unpushedOut || '0', 10) || 0;

    if (recentOut) {
      recentCommits = recentOut
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [hash, tsSec, author, msg] = line.split('\x1f');
          const timestamp = (Number.parseInt(tsSec || '0', 10) || 0) * 1000;
          return {
            hash: hash || '',
            timestamp,
            author: author || '',
            message: (msg || '').slice(0, 140),
          };
        });
      if (recentCommits.length > 0) {
        lastCommitAt = recentCommits[0].timestamp;
        lastCommitMsg = recentCommits[0].message;
        lastCommitAuthor = recentCommits[0].author;
      }
    }
  }

  // Pick biome deterministically from tech stack or name hash
  let biome = null;
  for (const rule of BIOME_BY_STACK) {
    if (techStack.some((t) => rule.match.includes(t))) {
      biome = rule.biome;
      break;
    }
  }
  if (!biome) {
    biome = FALLBACK_BIOMES[hashString(name) % FALLBACK_BIOMES.length];
  }

  const palette = CIV_PALETTE[hashString(workspacePath) % CIV_PALETTE.length];

  return {
    id,
    name,
    parentLabel,
    workspace: workspacePath,
    hasGit,
    branch,
    dirtyCount,
    dirtyFiles,
    commits7d,
    commits30d,
    unpushedCommits,
    lastCommitAt,
    lastCommitMsg,
    lastCommitAuthor,
    recentCommits,
    techStack,
    readmeSummary,
    openTodos,
    hasIcon: Boolean(iconPath),
    iconUrl: iconPath ? `/api/projects/icon/${encodeURIComponent(id)}` : null,
    biome,
    color: palette.primary,
    borderFill: palette.fill,
    dirMtimeMs,
  };
}

/**
 * Generates spiral coordinates on a 6-fold symmetric axial superlattice of exact hex distance 3.
 * Basis vectors u = (3, -1), v = (1, 2) guarantee every pair of adjacent city centers is at
 * hex distance 3 — so radius-1 claimed territories (7 hexes each) touch cleanly without overlapping!
 */
export function generateCitySuperlatticeCoords(count) {
  const u = { q: 3, r: -1 };
  const v = { q: 1, r: 2 };
  // Collect lattice coordinates (a, b) ordered by distance from origin (0, 0), spiral order
  const lattice = [];
  const maxRing = Math.ceil(Math.sqrt(Math.max(count, 1))) + 2;
  for (let a = -maxRing; a <= maxRing; a++) {
    for (let b = -maxRing; b <= maxRing; b++) {
      const ring = Math.max(Math.abs(a), Math.abs(b), Math.abs(a + b));
      const q = a * u.q + b * v.q;
      const r = a * u.r + b * v.r;
      const angle = Math.atan2(r * 1.5, q * Math.sqrt(3) + (r * Math.sqrt(3)) / 2);
      lattice.push({ q, r, ring, angle });
    }
  }
  lattice.sort((x, y) => {
    if (x.ring !== y.ring) return x.ring - y.ring;
    return x.angle - y.angle;
  });
  return lattice.slice(0, count).map(({ q, r, ring }) => ({ q, r, ring }));
}

function deriveEra(population, liveCount, visibility) {
  if (visibility === 'fog') return 'Ancient Era';
  if (liveCount >= 2 || population >= 9) return 'Information Era';
  if (liveCount >= 1 || population >= 6) return 'Industrial Era';
  if (population >= 4) return 'Renaissance Era';
  return 'Classical Era';
}

function deriveTier(population, isCapital) {
  if (isCapital) return 'Capital';
  if (population >= 8) return 'Metropolis';
  if (population >= 5) return 'Citadel';
  if (population >= 3) return 'City';
  return 'Outpost';
}

function collectRecentHistoryContext() {
  const workspaces = new Set();
  const handoffsByProject = new Map();
  try {
    const days = listLocalDays(14);
    const today = formatLocalDay();
    const todayHandoffs = readHandoffNotes(today);
    for (const h of todayHandoffs) {
      const key = (h.workspace && canonicalizeDir(h.workspace)) || (h.projectName || '').toLowerCase();
      if (!key) continue;
      if (!handoffsByProject.has(key)) handoffsByProject.set(key, []);
      handoffsByProject.get(key).push(h);
    }

    for (const d of days.slice(0, 7)) {
      const snap = readLocalSnapshot(d.day);
      if (snap && Array.isArray(snap.projects)) {
        for (const p of snap.projects) {
          if (p.workspace) {
            const real = canonicalizeDir(p.workspace);
            if (real) workspaces.add(real);
          }
        }
      }
      if (d.day !== today) {
        for (const h of readHandoffNotes(d.day)) {
          const key = (h.workspace && canonicalizeDir(h.workspace)) || (h.projectName || '').toLowerCase();
          if (!key) continue;
          if (!handoffsByProject.has(key)) handoffsByProject.set(key, []);
          if (handoffsByProject.get(key).length < 3) handoffsByProject.get(key).push(h);
        }
      }
    }
  } catch {}
  return { workspaces, handoffsByProject };
}

function discoverWorkspaces(store, scanDirs, historyWorkspaces) {
  const discovered = new Set();

  // 1. Live agent workspaces always included first
  if (store && store.agents) {
    for (const agent of store.agents.values()) {
      const real = canonicalizeDir(agent.workspace);
      if (real) discovered.add(real);
    }
  }

  // 2. Recent history workspaces
  for (const w of historyWorkspaces) {
    discovered.add(w);
  }

  // 3. Scan configured repo root directories (1 level deep)
  for (const rootDir of scanDirs) {
    let entries = [];
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (discovered.size >= MAX_DISCOVERED_REPOS) break;
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') {
        continue;
      }
      const full = path.join(rootDir, entry.name);
      const real = canonicalizeDir(full);
      if (!real || discovered.has(real)) continue;
      if (isProjectDirectory(real)) {
        discovered.add(real);
      } else {
        // Fallback: check 1 level deeper for wrapper folders like ~/Repo/OrgName/actual-repo
        try {
          const subEntries = fs.readdirSync(real, { withFileTypes: true });
          for (const sub of subEntries) {
            if (discovered.size >= MAX_DISCOVERED_REPOS) break;
            if (!sub.isDirectory() || sub.name.startsWith('.') || sub.name === 'node_modules') {
              continue;
            }
            const subReal = canonicalizeDir(path.join(real, sub.name));
            if (subReal && !discovered.has(subReal) && isProjectDirectory(subReal)) {
              discovered.add(subReal);
            }
          }
        } catch {}
      }
    }
  }

  return Array.from(discovered);
}

/**
 * Look up a previously discovered project by its stable ID (safe allowlist for icon/focus endpoints).
 */
export function getCachedProjectById(projectId) {
  return scanCache.projectsById.get(projectId) || null;
}

export function clearProjectMapCache() {
  scanCache = {
    ts: 0,
    key: '',
    projectsByPath: new Map(),
    projectsById: new Map(),
    scanDirs: [],
  };
}

function computeCityNextMove(p, liveAgents, handoffs, customNote, visibility) {
  const waitingAgent = liveAgents.find((a) => a.status === 'needs_input');
  if (waitingAgent) {
    const detail =
      waitingAgent.pendingPrompt?.command
        ? `$ ${waitingAgent.pendingPrompt.command}`
        : waitingAgent.pendingPrompt?.question || waitingAgent.currentStep || 'Waiting for approval';
    return {
      priority: 1,
      category: 'unblock',
      badge: '⚔ UNBLOCK NOW',
      title: `Approve or reply to ${waitingAgent.name}`,
      detail: cleanTodoText(detail),
      source: waitingAgent.name,
      agentId: waitingAgent.id,
    };
  }

  const reviewAgent = liveAgents.find((a) => a.status === 'needs_attention');
  if (reviewAgent) {
    const detail = reviewAgent.attentionReason || reviewAgent.currentStep || 'Turn complete — ready for review';
    return {
      priority: 2,
      category: 'review',
      badge: '★ REVIEW TURN',
      title: `Review ${reviewAgent.name}'s work & assign next step`,
      detail: cleanTodoText(detail),
      source: reviewAgent.name,
      agentId: reviewAgent.id,
    };
  }

  if (customNote && customNote.nextStep) {
    return {
      priority: 3,
      category: 'pinned',
      badge: '🧭 PINNED NEXT',
      title: customNote.nextStep,
      detail: 'Your saved next step for this project',
      source: 'Pinned Note',
    };
  }

  const handoffNext = handoffs.find((h) => h.nextSteps && h.nextSteps.trim());
  if (handoffNext) {
    return {
      priority: 4,
      category: 'todo',
      badge: '📜 HANDOFF NEXT',
      title: cleanTodoText(handoffNext.nextSteps),
      detail: handoffNext.goal ? `Goal: ${cleanTodoText(handoffNext.goal)}` : 'From latest InControl handoff',
      source: 'Handoff',
    };
  }

  const highPrioTodo = (p.openTodos || []).find((t) => t.highPriority);
  if (highPrioTodo) {
    return {
      priority: 4,
      category: 'todo',
      badge: '📜 OPEN TASK',
      title: highPrioTodo.text,
      detail: `${p.openTodos.length} unchecked task${p.openTodos.length === 1 ? '' : 's'} in ${highPrioTodo.source}`,
      source: highPrioTodo.source,
    };
  }

  if ((p.unpushedCommits || 0) > 0) {
    return {
      priority: 5,
      category: 'ship',
      badge: '🚀 PUSH COMMITS',
      title: `Push ${p.unpushedCommits} unpushed commit${p.unpushedCommits === 1 ? '' : 's'} on ${p.branch || 'HEAD'}`,
      detail: p.lastCommitMsg ? `Latest: ${p.lastCommitMsg}` : 'Local branch is ahead of origin',
      source: 'Git',
    };
  }

  if (p.dirtyCount > 0) {
    const noCommits = p.hasGit && !p.lastCommitAt;
    return {
      priority: visibility === 'illuminated' ? 5 : 6,
      category: 'commit',
      badge: noCommits ? '🌱 FIRST COMMIT' : '🔥 UNCOMMITTED',
      title: noCommits
        ? `Make initial commit (${p.dirtyCount} new file${p.dirtyCount === 1 ? '' : 's'})`
        : `Review & commit ${p.dirtyCount} uncommitted change${p.dirtyCount === 1 ? '' : 's'}`,
      detail: p.dirtyFiles?.[0] ? `Includes ${p.dirtyFiles.slice(0, 2).join(', ')}` : 'Working tree has unsaved changes',
      source: 'Git Status',
    };
  }

  const workingAgent = liveAgents.find((a) => a.status === 'working');
  if (workingAgent) {
    return {
      priority: 6,
      category: 'working',
      badge: '⚙ IN PROGRESS',
      title: `${workingAgent.name} is actively building`,
      detail: cleanTodoText(workingAgent.currentTask || workingAgent.currentStep || 'Working…'),
      source: workingAgent.name,
      agentId: workingAgent.id,
    };
  }

  const readmeTodo = (p.openTodos || [])[0];
  if (readmeTodo) {
    return {
      priority: 7,
      category: 'todo',
      badge: '🗺 ROADMAP',
      title: readmeTodo.text,
      detail: `From ${readmeTodo.source}`,
      source: readmeTodo.source,
    };
  }

  if (visibility === 'fog') {
    return {
      priority: 9,
      category: 'dormant',
      badge: '☁ DORMANT',
      title: 'In Fog of War — revive or archive',
      detail: p.lastCommitMsg ? `Last stopped at: ${p.lastCommitMsg}` : 'No recent commits in 30+ days',
      source: 'Archive',
    };
  }

  return {
    priority: 8,
    category: 'resume',
    badge: '✦ READY',
    title: 'Clean tree — pick your next feature or pin a next step',
    detail: p.lastCommitMsg ? `Last commit: ${p.lastCommitMsg}` : 'Repository is clean and up to date',
    source: 'Git',
  };
}

/**
 * Builds the complete Civilization World Map payload combining cached git/repo telemetry
 * with real-time live agent state from the InControl store.
 */
export async function buildProjectWorldMap(store, options = {}) {
  const now = Date.now();
  const forceRefresh = Boolean(options.refresh);
  const scanDirs = resolveScanDirectories(options.scanDirs);
  const { workspaces: historyWorkspaces, handoffsByProject } = collectRecentHistoryContext();
  const savedNotes = loadProjectNotes();

  const workspaceList = discoverWorkspaces(store, scanDirs, historyWorkspaces);
  const cacheKey = `${scanDirs.join('|')}::${workspaceList.slice().sort().join('|')}`;

  const cacheValid =
    !forceRefresh &&
    scanCache.ts > 0 &&
    now - scanCache.ts < SCAN_CACHE_TTL_MS &&
    scanCache.key === cacheKey;

  let baseProjects;
  if (cacheValid) {
    baseProjects = Array.from(scanCache.projectsByPath.values());
  } else {
    baseProjects = await Promise.all(workspaceList.map((w) => inspectProjectTelemetry(w)));
    const byPath = new Map();
    const byId = new Map();
    for (const p of baseProjects) {
      byPath.set(p.workspace, p);
      byId.set(p.id, p);
    }
    scanCache = {
      ts: now,
      key: cacheKey,
      projectsByPath: byPath,
      projectsById: byId,
      scanDirs,
    };
  }

  // Group live agents by canonical workspace path (with fallback match on project name)
  const agentsByWorkspace = new Map();
  const unmatchedAgents = [];
  if (store && store.agents) {
    for (const agent of store.agents.values()) {
      const serialized = typeof store.serializeAgent === 'function' ? store.serializeAgent(agent) : agent;
      const real = canonicalizeDir(agent.workspace);
      if (real && scanCache.projectsByPath.has(real)) {
        if (!agentsByWorkspace.has(real)) agentsByWorkspace.set(real, []);
        agentsByWorkspace.get(real).push(serialized);
      } else if (real) {
        // Check if agent workspace is a subdirectory of a discovered project
        let matched = null;
        for (const projPath of scanCache.projectsByPath.keys()) {
          const rel = path.relative(projPath, real);
          if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
            matched = projPath;
            break;
          }
        }
        if (matched) {
          if (!agentsByWorkspace.has(matched)) agentsByWorkspace.set(matched, []);
          agentsByWorkspace.get(matched).push(serialized);
        } else {
          unmatchedAgents.push(serialized);
        }
      } else {
        unmatchedAgents.push(serialized);
      }
    }
  }

  // Detect duplicate project basenames so UI can show disambiguating parent folder badge
  const nameCounts = new Map();
  for (const p of baseProjects) {
    nameCounts.set(p.name.toLowerCase(), (nameCounts.get(p.name.toLowerCase()) || 0) + 1);
  }

  // Merge telemetry + live agents into Civilization City records
  const enriched = baseProjects.map((p) => {
    const liveAgents = (agentsByWorkspace.get(p.workspace) || []).sort((a, b) => {
      const prio = { needs_input: 0, needs_attention: 1, working: 2, idle: 3 };
      return (prio[a.status] ?? 9) - (prio[b.status] ?? 9);
    });

    const hasNeedsInput = liveAgents.some((a) => a.status === 'needs_input');
    const hasNeedsAttention = liveAgents.some((a) => a.status === 'needs_attention');
    const hasWorking = liveAgents.some((a) => a.status === 'working');
    const hasLiveAgent = liveAgents.length > 0;

    const latestActivityAt = Math.max(
      p.lastCommitAt || 0,
      p.dirtyCount > 0 ? p.dirMtimeMs || 0 : 0,
      ...liveAgents.map((a) => a.updatedAt || 0)
    );
    const ageMs = latestActivityAt > 0 ? Math.max(0, now - latestActivityAt) : Number.POSITIVE_INFINITY;

    let visibility = 'fog';
    if (hasNeedsInput || hasNeedsAttention || hasWorking || p.commits7d > 0 || ageMs <= ACTIVE_WINDOW_MS) {
      visibility = 'illuminated';
    } else if (hasLiveAgent || p.commits30d > 0 || p.dirtyCount > 0 || ageMs <= EXPLORED_WINDOW_MS) {
      visibility = 'explored';
    }

    let status = 'dormant';
    if (hasNeedsInput) status = 'needs_input';
    else if (hasNeedsAttention) status = 'needs_attention';
    else if (hasWorking) status = 'working';
    else if (visibility === 'illuminated') status = 'active';
    else if (visibility === 'explored') status = 'explored';

    // City Population (1..12) drives citadel size & claimed hex territory
    const rawPop =
      1 +
      Math.min(4, Math.ceil(p.commits7d / 2)) +
      Math.min(3, Math.ceil(p.commits30d / 8)) +
      Math.min(3, liveAgents.length) +
      (p.dirtyCount > 0 ? 1 : 0);
    const population = Math.max(1, Math.min(12, visibility === 'fog' ? Math.min(2, rawPop) : rawPop));

    // Activity score for ordering closest to center of the continent
    const activityScore =
      (hasNeedsInput ? 1000 : 0) +
      (hasNeedsAttention ? 600 : 0) +
      (hasWorking ? 400 : 0) +
      liveAgents.length * 120 +
      p.commits7d * 35 +
      p.commits30d * 6 +
      (p.dirtyCount > 0 ? 45 : 0) +
      (visibility === 'illuminated' ? 200 : visibility === 'explored' ? 50 : 0) +
      (latestActivityAt > 0 ? Math.max(0, 30 - ageMs / (24 * 3600 * 1000)) : 0);

    const handoffs =
      handoffsByProject.get(p.workspace) ||
      handoffsByProject.get(p.name.toLowerCase()) ||
      [];

    // Best 1-line live summary for the city card & inspector
    const primaryAgent = liveAgents[0] || null;
    const summary =
      (primaryAgent && (primaryAgent.pendingPrompt?.question || primaryAgent.attentionReason || primaryAgent.currentTask || primaryAgent.currentStep)) ||
      (handoffs[0]?.goal) ||
      p.readmeSummary ||
      p.lastCommitMsg ||
      (p.hasGit ? `On branch ${p.branch || 'main'}` : 'Local workspace');

    const duplicateName = (nameCounts.get(p.name.toLowerCase()) || 0) > 1;
    const displayName = duplicateName ? `${p.name} (${p.parentLabel})` : p.name;
    const customNote = savedNotes[p.workspace] || null;
    const nextMove = computeCityNextMove(p, liveAgents, handoffs, customNote, visibility);

    return {
      ...p,
      displayName,
      visibility,
      status,
      population,
      era: deriveEra(population, liveAgents.length, visibility),
      activityScore,
      latestActivityAt,
      summary: String(summary).slice(0, 200),
      liveAgents,
      handoffs: handoffs.slice(0, 3),
      customNextStep: customNote?.nextStep || '',
      nextMove,
      yields: {
        production: p.commits7d,
        science: p.commits30d,
        agents: liveAgents.length,
        unrest: p.dirtyCount,
      },
    };
  });

  // Sort most active / urgent empires first so Capitals sit in the heart of the continent
  enriched.sort((a, b) => {
    if (b.activityScore !== a.activityScore) return b.activityScore - a.activityScore;
    return a.name.localeCompare(b.name);
  });

  // Assign deterministic non-overlapping Civilization hex coordinates
  const coords = generateCitySuperlatticeCoords(enriched.length);
  const cities = enriched.map((city, idx) => {
    const isCapital = idx === 0 && city.visibility !== 'fog';
    const pos = coords[idx] || { q: idx * 3, r: 0, ring: 1 };
    // Territory radius: 1 for illuminated/explored (up to 7 hexes), 0 (single outpost tile) for fog
    const territoryCount =
      city.visibility === 'fog'
        ? 1
        : isCapital
          ? 7
          : Math.min(7, Math.max(3, 1 + Math.ceil(city.population / 2)));

    return {
      ...city,
      isCapital,
      tier: deriveTier(city.population, isCapital),
      q: pos.q,
      r: pos.r,
      ring: pos.ring,
      territoryCount,
    };
  });

  // Build Trade Routes connecting active cities (e.g. from Capital to other live/illuminated cities)
  const tradeRoutes = [];
  if (cities.length >= 2) {
    const capital = cities[0];
    const illuminated = cities.filter((c) => c.visibility === 'illuminated');
    for (let i = 1; i < illuminated.length && tradeRoutes.length < 8; i++) {
      const target = illuminated[i];
      const sharedProvider =
        capital.liveAgents.some((a) => target.liveAgents.some((b) => a.provider === b.provider)) ||
        target.liveAgents.length > 0;
      tradeRoutes.push({
        from: capital.id,
        to: target.id,
        fromCoord: { q: capital.q, r: capital.r },
        toCoord: { q: target.q, r: target.r },
        active: sharedProvider || target.status === 'working' || target.status === 'needs_input',
      });
    }
  }

  // Empire-wide summary stats (Turn = day of year)
  const dateNow = new Date(now);
  const startOfYear = new Date(dateNow.getFullYear(), 0, 0);
  const turn = Math.floor((dateNow - startOfYear) / (24 * 60 * 60 * 1000));

  const empire = {
    turn,
    dateLabel: dateNow.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    totalCities: cities.length,
    illuminatedCities: cities.filter((c) => c.visibility === 'illuminated').length,
    exploredCities: cities.filter((c) => c.visibility === 'explored').length,
    fogCities: cities.filter((c) => c.visibility === 'fog').length,
    needsInputCities: cities.filter((c) => c.status === 'needs_input').length,
    needsAttentionCities: cities.filter((c) => c.status === 'needs_attention').length,
    workingCities: cities.filter((c) => c.status === 'working').length,
    totalAgents: cities.reduce((sum, c) => sum + c.liveAgents.length, 0) + unmatchedAgents.length,
    commits7d: cities.reduce((sum, c) => sum + c.commits7d, 0),
    commits30d: cities.reduce((sum, c) => sum + c.commits30d, 0),
    dirtyFiles: cities.reduce((sum, c) => sum + c.dirtyCount, 0),
    scanDirs,
  };

  // Empire-wide prioritized "What's Next" queue (Civ VI Strategic Advisor / Next Turn orders)
  const nextMoves = cities
    .filter((c) => c.nextMove && c.nextMove.priority <= 7)
    .map((c) => ({
      cityId: c.id,
      cityName: c.displayName,
      visibility: c.visibility,
      branch: c.branch,
      isCapital: c.isCapital,
      activityScore: c.activityScore,
      ...c.nextMove,
    }))
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return b.activityScore - a.activityScore;
    });

  return {
    ok: true,
    generatedAt: now,
    cached: cacheValid,
    empire,
    cities,
    nextMoves,
    tradeRoutes,
    unmatchedAgents,
  };
}
