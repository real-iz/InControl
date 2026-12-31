// TheOne · Civilization Empire World Map
// Interactive hex-grid world map of active projects, live AI agents (Units), and Fog of War.

const $ = (sel) => document.querySelector(sel);

const canvas = $('#civ-canvas');
const ctx = canvas.getContext('2d');
const miniCanvas = $('#civ-minimap');
const miniCtx = miniCanvas.getContext('2d');
const tooltipEl = $('#map-tooltip');

// Pointy-top hex geometry
const HEX_SIZE = 54;
const SQRT3 = Math.sqrt(3);

// Six axial neighbors for pointy-top hexes (ordered clockwise from E)
const HEX_DIRS = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

// Biome base styling (illuminated & fog palettes)
const BIOME_STYLES = {
  plains: { top: '#254236', bottom: '#1a3128', accent: '#3d6b4c', label: 'Sunlit Plains' },
  forest: { top: '#18362f', bottom: '#102521', accent: '#275948', label: 'Emerald Forest' },
  coast: { top: '#173848', bottom: '#102634', accent: '#255c72', label: 'Azure Coast' },
  mountain: { top: '#2b3248', bottom: '#1d2233', accent: '#485478', label: 'Alpine Highlands' },
  volcano: { top: '#3a222a', bottom: '#26151c', accent: '#6b323b', label: 'Obsidian Forge' },
  desert: { top: '#433622', bottom: '#2e2416', accent: '#6e5632', label: 'Golden Dunes' },
  tundra: { top: '#283642', bottom: '#1b2630', accent: '#41596b', label: 'Frostlands' },
  wilderness: { top: '#162733', bottom: '#0f1c26', accent: '#1f3647', label: 'Frontier' },
};

const FOG_HEX_FILL = '#14171c';
const FOG_HEX_STROKE = 'rgba(148, 163, 184, 0.16)';

// Application state
let worldData = null;
let realWorldData = null;
let demoMode =
  new URLSearchParams(location.search).get('demo') === '1' ||
  localStorage.getItem('incontrol.demo') === 'on';
let activeFilter = 'all';
let searchQuery = '';
let revealFog = false;
let selectedCityId = null;
let hoveredTarget = null; // { kind: 'city'|'unit', city, unit? }
let nextMoveCursor = 0;

// Camera state (world coords -> screen coords)
const camera = {
  x: 0,
  y: 0,
  zoom: 1.0,
  targetX: 0,
  targetY: 0,
  targetZoom: 1.0,
  initialized: false,
};

// Pointer / Touch interaction state
let isDragging = false;
let dragMoved = false;
let dragStartX = 0;
let dragStartY = 0;
let camStartX = 0;
let camStartY = 0;
let pinchStartDist = 0;
let pinchStartZoom = 1;
const activePointers = new Map();

// World render caches
let worldHexes = new Map(); // key "q,r" -> { q, r, biome, ownerCityId, isCenter, isCoast }
let unitPositions = []; // [{ agent, city, wx, wy, q, r }]
let cityBounds = { minX: -500, maxX: 500, minY: -400, maxY: 400 };
const iconImageCache = new Map(); // url -> HTMLImageElement | 'loading' | 'err'

// WebSocket state
let ws = null;
let reconnectMs = 700;
let toastTimer = null;

// ==================== DEMO EMPIRE DATA ====================
function buildDemoEmpire() {
  const now = Date.now();
  const demoCities = [
    {
      id: 'demo-incontrol',
      name: 'TheOne',
      displayName: 'TheOne',
      parentLabel: 'Repo',
      workspace: '~/Repo/InControl',
      hasGit: true,
      branch: 'main',
      dirtyCount: 3,
      dirtyFiles: ['M src/server/project-map.js', 'M public/map.js', '?? docs/empire.png'],
      commits7d: 14,
      commits30d: 42,
      lastCommitAt: now - 18 * 60 * 1000,
      lastCommitMsg: 'feat(map): add Civilization-style hex world map',
      recentCommits: [
        { hash: 'cece155', timestamp: now - 18 * 60 * 1000, author: 'IZ', message: 'feat(map): add Civilization-style hex world map' },
        { hash: '3789a0b', timestamp: now - 5 * 3600 * 1000, author: 'IZ', message: 'feat(demo): add 20-second interactive approval demo' },
        { hash: '990bbaf', timestamp: now - 24 * 3600 * 1000, author: 'IZ', message: 'feat: Dynamic Notch handle & Antigravity sidecar bridge' },
      ],
      techStack: ['Node.js', 'Swift', 'Railway'],
      readmeSummary: 'One always-on side panel and cross-device control center for all your AI coding agents.',
      biome: 'coast',
      color: '#e8c468',
      borderFill: 'rgba(232, 196, 104, 0.22)',
      visibility: 'illuminated',
      status: 'needs_input',
      population: 10,
      era: 'Information Era',
      tier: 'Capital',
      isCapital: true,
      q: 0,
      r: 0,
      ring: 0,
      territoryCount: 7,
      summary: 'Allow Claude Code to run database migration on staging?',
      yields: { production: 14, science: 42, agents: 2, unrest: 3 },
      liveAgents: [
        {
          id: 'demo-agent-1',
          name: 'Claude Code',
          provider: 'claude-code',
          ide: 'Terminal',
          status: 'needs_input',
          currentTask: 'Ship Empire World Map & push release',
          currentStep: 'Waiting for Bash approval',
          pendingPrompt: {
            requestId: 'demo-req-1',
            question: 'Allow Claude Code to run the release test suite & publish?',
            command: 'npm test && npm run pack:check',
            options: [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }],
          },
          toolIconUrl: '/api/icons/tool/claude',
        },
        {
          id: 'demo-agent-2',
          name: 'Antigravity',
          provider: 'antigravity',
          ide: 'Antigravity',
          status: 'working',
          currentTask: 'Polishing Civilization canvas shaders',
          currentStep: 'Rendering territory border glow & minimap',
          toolIconUrl: '/api/icons/tool/antigravity',
        },
      ],
      handoffs: [],
    },
    {
      id: 'demo-servetime',
      name: 'ServeTime',
      displayName: 'ServeTime',
      parentLabel: 'Repo',
      workspace: '~/Repo/ServeTime',
      hasGit: true,
      branch: 'feat/live-booking',
      dirtyCount: 6,
      dirtyFiles: ['M src/booking/scheduler.ts', 'M app/courts/page.tsx'],
      commits7d: 9,
      commits30d: 26,
      lastCommitAt: now - 2 * 3600 * 1000,
      lastCommitMsg: 'feat(courts): real-time availability sync',
      recentCommits: [
        { hash: 'a91f42c', timestamp: now - 2 * 3600 * 1000, author: 'IZ', message: 'feat(courts): real-time availability sync' },
        { hash: '7f02be1', timestamp: now - 16 * 3600 * 1000, author: 'IZ', message: 'fix(auth): refresh session cookie cleanly' },
      ],
      techStack: ['Next.js', 'TypeScript', 'Supabase'],
      readmeSummary: 'Smart court booking and club scheduling platform with instant mobile check-in.',
      biome: 'plains',
      color: '#34d399',
      borderFill: 'rgba(52, 211, 153, 0.20)',
      visibility: 'illuminated',
      status: 'working',
      population: 7,
      era: 'Industrial Era',
      tier: 'Citadel',
      isCapital: false,
      q: 3,
      r: -1,
      ring: 1,
      territoryCount: 6,
      summary: 'Implementing real-time slot locking & Stripe checkout webhook',
      yields: { production: 9, science: 26, agents: 1, unrest: 6 },
      liveAgents: [
        {
          id: 'demo-agent-3',
          name: 'Codex',
          provider: 'codex',
          ide: 'ChatGPT App',
          status: 'working',
          currentTask: 'Implement slot locking & webhook verification',
          currentStep: 'Writing unit tests for concurrent bookings',
          toolIconUrl: '/api/icons/tool/chatgpt',
        },
      ],
      handoffs: [],
    },
    {
      id: 'demo-breast',
      name: 'Breast-Novartis',
      displayName: 'Breast-Novartis',
      parentLabel: 'Repo',
      workspace: '~/Repo/Breast-Novartis',
      hasGit: true,
      branch: 'exp/biomarker-v4',
      dirtyCount: 12,
      dirtyFiles: ['M pipelines/train.py', 'M notebooks/eval_auc.ipynb'],
      commits7d: 5,
      commits30d: 18,
      lastCommitAt: now - 6 * 3600 * 1000,
      lastCommitMsg: 'feat(eval): cross-validation ROC & calibration curves',
      recentCommits: [
        { hash: '44d91a0', timestamp: now - 6 * 3600 * 1000, author: 'IZ', message: 'feat(eval): cross-validation ROC & calibration curves' },
      ],
      techStack: ['Python', 'ML/AI'],
      readmeSummary: 'Clinical survival modeling and multi-modal biomarker evaluation pipeline.',
      biome: 'mountain',
      color: '#c084fc',
      borderFill: 'rgba(192, 132, 252, 0.20)',
      visibility: 'illuminated',
      status: 'needs_attention',
      population: 6,
      era: 'Industrial Era',
      tier: 'Citadel',
      isCapital: false,
      q: 1,
      r: 2,
      ring: 1,
      territoryCount: 5,
      summary: 'Evaluation finished (AUC 0.892) — ready for your review',
      yields: { production: 5, science: 18, agents: 1, unrest: 12 },
      liveAgents: [
        {
          id: 'demo-agent-4',
          name: 'Cursor',
          provider: 'cursor',
          ide: 'Cursor',
          status: 'needs_attention',
          currentTask: 'Run 5-fold stratified evaluation',
          currentStep: 'Validation complete — AUC improved +0.024',
          attentionReason: 'Validation run complete — ready for review',
          toolIconUrl: '/api/icons/tool/cursor',
        },
      ],
      handoffs: [],
    },
    {
      id: 'demo-video-tagger',
      name: 'video-tagger',
      displayName: 'video-tagger',
      parentLabel: 'Repo',
      workspace: '~/Repo/video-tagger',
      hasGit: true,
      branch: 'main',
      dirtyCount: 0,
      dirtyFiles: [],
      commits7d: 2,
      commits30d: 8,
      lastCommitAt: now - 4 * 86400 * 1000,
      lastCommitMsg: 'feat(worker): Gemini video tagging BullMQ pipeline',
      recentCommits: [
        { hash: '82f01aa', timestamp: now - 4 * 86400 * 1000, author: 'IZ', message: 'feat(worker): Gemini video tagging BullMQ pipeline' },
      ],
      techStack: ['Next.js', 'Docker', 'Railway'],
      readmeSummary: 'Upload short clips and auto-tag scenes, objects, and products with Gemini.',
      biome: 'volcano',
      color: '#fb923c',
      borderFill: 'rgba(251, 146, 60, 0.20)',
      visibility: 'illuminated',
      status: 'active',
      population: 4,
      era: 'Renaissance Era',
      tier: 'City',
      isCapital: false,
      q: -2,
      r: 3,
      ring: 1,
      territoryCount: 4,
      summary: 'Upload short clips and auto-tag scenes, objects, and products with Gemini.',
      yields: { production: 2, science: 8, agents: 0, unrest: 0 },
      liveAgents: [],
      handoffs: [],
    },
    {
      id: 'demo-dialed',
      name: 'dialed',
      displayName: 'dialed',
      parentLabel: 'Repo',
      workspace: '~/Repo/dialed',
      hasGit: true,
      branch: 'main',
      dirtyCount: 2,
      dirtyFiles: ['M src/routes/voice.ts'],
      commits7d: 0,
      commits30d: 4,
      lastCommitAt: now - 14 * 86400 * 1000,
      lastCommitMsg: 'chore: polish landing visuals',
      recentCommits: [],
      techStack: ['TypeScript', 'Docker'],
      readmeSummary: 'Precision personal productivity and voice workflow companion.',
      biome: 'desert',
      color: '#38bdf8',
      borderFill: 'rgba(56, 189, 248, 0.20)',
      visibility: 'explored',
      status: 'explored',
      population: 3,
      era: 'Classical Era',
      tier: 'City',
      isCapital: false,
      q: -3,
      r: 1,
      ring: 1,
      territoryCount: 3,
      summary: 'Precision personal productivity and voice workflow companion.',
      yields: { production: 0, science: 4, agents: 0, unrest: 2 },
      liveAgents: [],
      handoffs: [],
    },
    {
      id: 'demo-gym-agents',
      name: 'gym-agents',
      displayName: 'gym-agents',
      parentLabel: 'Repo',
      workspace: '~/Repo/gym-agents',
      hasGit: true,
      branch: 'main',
      dirtyCount: 0,
      dirtyFiles: [],
      commits7d: 0,
      commits30d: 0,
      lastCommitAt: now - 48 * 86400 * 1000,
      lastCommitMsg: 'feat: initial multi-agent coach prototype',
      recentCommits: [],
      techStack: ['Python', 'Docker'],
      readmeSummary: 'Autonomous workout planner & coaching agents (dormant — Fog of War).',
      biome: 'tundra',
      color: '#60a5fa',
      borderFill: 'rgba(96, 165, 250, 0.18)',
      visibility: 'fog',
      status: 'dormant',
      population: 1,
      era: 'Ancient Era',
      tier: 'Outpost',
      isCapital: false,
      q: -1,
      r: -2,
      ring: 1,
      territoryCount: 1,
      summary: 'Autonomous workout planner & coaching agents.',
      yields: { production: 0, science: 0, agents: 0, unrest: 0 },
      liveAgents: [],
      handoffs: [],
    },
    {
      id: 'demo-context-os',
      name: 'context-os',
      displayName: 'context-os',
      parentLabel: 'Repo',
      workspace: '~/Repo/context-os',
      hasGit: true,
      branch: 'main',
      dirtyCount: 0,
      dirtyFiles: [],
      commits7d: 0,
      commits30d: 0,
      lastCommitAt: now - 54 * 86400 * 1000,
      lastCommitMsg: 'docs: initial architecture notes',
      recentCommits: [],
      techStack: ['Node.js', 'TypeScript'],
      readmeSummary: 'Persistent developer memory layer (dormant — Fog of War).',
      biome: 'forest',
      color: '#2dd4bf',
      borderFill: 'rgba(45, 212, 191, 0.18)',
      visibility: 'fog',
      status: 'dormant',
      population: 1,
      era: 'Ancient Era',
      tier: 'Outpost',
      isCapital: false,
      q: 2,
      r: -3,
      ring: 1,
      territoryCount: 1,
      summary: 'Persistent developer memory layer.',
      yields: { production: 0, science: 0, agents: 0, unrest: 0 },
      liveAgents: [],
      handoffs: [],
    },
  ];

  const demoNextMoves = [
    {
      cityId: 'demo-incontrol',
      cityName: 'TheOne',
      visibility: 'illuminated',
      branch: 'main',
      isCapital: true,
      priority: 1,
      category: 'unblock',
      badge: '⚔ UNBLOCK NOW',
      title: 'Approve or reply to Claude Code',
      detail: '$ npm test && npm run pack:check',
      source: 'Claude Code',
    },
    {
      cityId: 'demo-breast',
      cityName: 'Breast-Novartis',
      visibility: 'illuminated',
      branch: 'exp/biomarker-v4',
      isCapital: false,
      priority: 2,
      category: 'review',
      badge: '★ REVIEW TURN',
      title: "Review Cursor's work & assign next step",
      detail: 'Validation run complete — AUC improved +0.024',
      source: 'Cursor',
    },
    {
      cityId: 'demo-video-tagger',
      cityName: 'video-tagger',
      visibility: 'illuminated',
      branch: 'main',
      isCapital: false,
      priority: 4,
      category: 'todo',
      badge: '📜 OPEN TASK',
      title: 'Provision Supabase + Mux + Stripe env vars and run clip eval',
      detail: '3 unchecked tasks in ACTION_LOG.md',
      source: 'ACTION_LOG.md',
    },
    {
      cityId: 'demo-servetime',
      cityName: 'ServeTime',
      visibility: 'illuminated',
      branch: 'feat/live-booking',
      isCapital: false,
      priority: 5,
      category: 'commit',
      badge: '🔥 UNCOMMITTED',
      title: 'Review & commit 6 uncommitted changes',
      detail: 'Includes M src/booking/scheduler.ts, M app/courts/page.tsx',
      source: 'Git Status',
    },
  ];
  for (const nm of demoNextMoves) {
    const c = demoCities.find((x) => x.id === nm.cityId);
    if (c) c.nextMove = nm;
  }

  return {
    ok: true,
    generatedAt: now,
    empire: {
      turn: 365,
      dateLabel: 'Demo Empire',
      totalCities: demoCities.length,
      illuminatedCities: 4,
      exploredCities: 1,
      fogCities: 2,
      needsInputCities: 1,
      needsAttentionCities: 1,
      workingCities: 1,
      totalAgents: 4,
      commits7d: 30,
      commits30d: 98,
      dirtyFiles: 23,
      scanDirs: ['~/Repo'],
    },
    cities: demoCities,
    nextMoves: demoNextMoves,
    tradeRoutes: [
      { from: 'demo-incontrol', to: 'demo-servetime', fromCoord: { q: 0, r: 0 }, toCoord: { q: 3, r: -1 }, active: true },
      { from: 'demo-incontrol', to: 'demo-breast', fromCoord: { q: 0, r: 0 }, toCoord: { q: 1, r: 2 }, active: true },
      { from: 'demo-incontrol', to: 'demo-video-tagger', fromCoord: { q: 0, r: 0 }, toCoord: { q: -2, r: 3 }, active: false },
    ],
  };
}

// ==================== HEX MATH ====================
function hexKey(q, r) {
  return `${q},${r}`;
}

function axialToPixel(q, r, size = HEX_SIZE) {
  const x = size * (SQRT3 * q + (SQRT3 / 2) * r);
  const y = size * (1.5 * r);
  return { x, y };
}

function hexCorner(cx, cy, size, i) {
  const angleDeg = 60 * i - 30;
  const rad = (Math.PI / 180) * angleDeg;
  return { x: cx + size * Math.cos(rad), y: cy + size * Math.sin(rad) };
}

function worldToScreen(wx, wy) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  return {
    x: (wx - camera.x) * camera.zoom + w / 2,
    y: (wy - camera.y) * camera.zoom + h / 2,
  };
}

function screenToWorld(sx, sy) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  return {
    x: (sx - w / 2) / camera.zoom + camera.x,
    y: (sy - h / 2) / camera.zoom + camera.y,
  };
}

function hashPair(q, r) {
  let n = Math.imul(q, 374761393) + Math.imul(r, 668265263);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

// ==================== WORLD GEOMETRY BUILDER ====================
function getVisibleCities() {
  if (!worldData) return [];
  const q = searchQuery.trim().toLowerCase();
  return worldData.cities.filter((c) => {
    if (activeFilter === 'illuminated' && c.visibility !== 'illuminated') return false;
    if (activeFilter === 'alerts' && c.status !== 'needs_input' && c.status !== 'needs_attention') return false;
    if (activeFilter === 'fog' && c.visibility !== 'fog') return false;
    if (q) {
      const hay = `${c.displayName} ${c.name} ${c.summary} ${(c.techStack || []).join(' ')} ${c.branch || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function rebuildWorldGeometry() {
  worldHexes = new Map();
  unitPositions = [];
  if (!worldData || !worldData.cities.length) return;

  const cities = worldData.cities;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  // 1. Place each city center + its claimed territory hex ring (1..7 hexes)
  for (const city of cities) {
    const centerKey = hexKey(city.q, city.r);
    worldHexes.set(centerKey, {
      q: city.q,
      r: city.r,
      biome: city.biome || 'plains',
      ownerCityId: city.id,
      ownerCity: city,
      isCenter: true,
    });

    const p = axialToPixel(city.q, city.r);
    minX = Math.min(minX, p.x - HEX_SIZE * 2.5);
    maxX = Math.max(maxX, p.x + HEX_SIZE * 2.5);
    minY = Math.min(minY, p.y - HEX_SIZE * 2.5);
    maxY = Math.max(maxY, p.y + HEX_SIZE * 2.5);

    const extraCount = Math.max(0, Math.min(6, (city.territoryCount || 1) - 1));
    const seed = Math.floor(hashPair(city.q, city.r) * 6);
    const claimedNeighbors = [];
    for (let i = 0; i < extraCount; i++) {
      const d = HEX_DIRS[(seed + i) % 6];
      const nq = city.q + d.q;
      const nr = city.r + d.r;
      const nk = hexKey(nq, nr);
      if (!worldHexes.has(nk)) {
        worldHexes.set(nk, {
          q: nq,
          r: nr,
          biome: city.biome || 'plains',
          ownerCityId: city.id,
          ownerCity: city,
          isCenter: false,
        });
        claimedNeighbors.push({ q: nq, r: nr });
      }
    }

    // Station live agents (Units) on adjacent territory hexes around the city
    const agents = city.liveAgents || [];
    for (let aIdx = 0; aIdx < agents.length; aIdx++) {
      const agent = agents[aIdx];
      const slot =
        claimedNeighbors[aIdx % Math.max(1, claimedNeighbors.length)] || {
          q: city.q + HEX_DIRS[aIdx % 6].q,
          r: city.r + HEX_DIRS[aIdx % 6].r,
        };
      const up = axialToPixel(slot.q, slot.r);
      // Slight offset if more agents than claimed neighbors
      const extraRingOffset = aIdx >= 6 ? 18 : 0;
      const angle = (aIdx * 1.1) % (Math.PI * 2);
      unitPositions.push({
        agent,
        city,
        q: slot.q,
        r: slot.r,
        wx: up.x + Math.cos(angle) * extraRingOffset,
        wy: up.y + Math.sin(angle) * extraRingOffset,
      });
    }
  }

  // 2. Add organic neutral wilderness/frontier buffer hexes around cities so it feels like a real continent
  const baseKeys = Array.from(worldHexes.values());
  for (const h of baseKeys) {
    for (const d of HEX_DIRS) {
      const nq = h.q + d.q;
      const nr = h.r + d.r;
      const nk = hexKey(nq, nr);
      if (!worldHexes.has(nk)) {
        const roll = hashPair(nq, nr);
        // Natural jagged coastline — ~68% land border, rest becomes ocean inlet
        if (roll < 0.68 || h.isCenter) {
          worldHexes.set(nk, {
            q: nq,
            r: nr,
            biome: roll < 0.25 ? 'forest' : roll < 0.45 ? 'coast' : 'wilderness',
            ownerCityId: null,
            ownerCity: null,
            isCenter: false,
            isWilderness: true,
          });
        }
      }
    }
  }

  cityBounds = {
    minX: Number.isFinite(minX) ? minX : -400,
    maxX: Number.isFinite(maxX) ? maxX : 400,
    minY: Number.isFinite(minY) ? minY : -300,
    maxY: Number.isFinite(maxY) ? maxY : 300,
  };
}

function fitCameraToEmpire(instant = false) {
  const w = canvas.clientWidth || window.innerWidth;
  const h = canvas.clientHeight || window.innerHeight;
  const spanX = Math.max(360, cityBounds.maxX - cityBounds.minX + 180);
  const spanY = Math.max(300, cityBounds.maxY - cityBounds.minY + 180);
  const cx = (cityBounds.minX + cityBounds.maxX) / 2;
  const cy = (cityBounds.minY + cityBounds.maxY) / 2;
  const z = Math.max(0.48, Math.min(1.18, Math.min((w - 80) / spanX, (h - 140) / spanY)));

  camera.targetX = cx;
  camera.targetY = cy;
  camera.targetZoom = z;
  if (instant) {
    camera.x = cx;
    camera.y = cy;
    camera.zoom = z;
  }
}

function focusCameraOnCity(city, zoomLevel = 1.15) {
  const p = axialToPixel(city.q, city.r);
  // Shift slightly left on wide screens so City Inspector on the right doesn't cover the city
  const inspectorOffset = window.innerWidth > 820 ? 130 / zoomLevel : 0;
  camera.targetX = p.x + inspectorOffset;
  camera.targetY = p.y;
  camera.targetZoom = Math.max(camera.targetZoom, zoomLevel);
}

// ==================== IMAGE LOADER ====================
function getCachedImage(url) {
  if (!url) return null;
  const entry = iconImageCache.get(url);
  if (entry instanceof HTMLImageElement) return entry;
  if (entry === 'loading' || entry === 'err') return null;
  iconImageCache.set(url, 'loading');
  const img = new Image();
  img.onload = () => iconImageCache.set(url, img);
  img.onerror = () => iconImageCache.set(url, 'err');
  img.src = url;
  return null;
}

// ==================== CANVAS DRAWING ====================
function traceHexPath(c, cx, cy, size) {
  c.beginPath();
  for (let i = 0; i < 6; i++) {
    const pt = hexCorner(cx, cy, size, i);
    if (i === 0) c.moveTo(pt.x, pt.y);
    else c.lineTo(pt.x, pt.y);
  }
  c.closePath();
}

function drawOceanBackground(w, h, time) {
  // Deep nocturnal cartographic ocean gradient
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.45, 60, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
  grad.addColorStop(0, '#0d2233');
  grad.addColorStop(0.55, '#081623');
  grad.addColorStop(1, '#040b12');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Faint cartographic ocean hex grid in viewport
  const topLeft = screenToWorld(0, 0);
  const botRight = screenToWorld(w, h);
  const minR = Math.floor(topLeft.y / (HEX_SIZE * 1.5)) - 2;
  const maxR = Math.ceil(botRight.y / (HEX_SIZE * 1.5)) + 2;

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-camera.x, -camera.y);

  ctx.strokeStyle = 'rgba(56, 189, 248, 0.045)';
  ctx.lineWidth = 1 / camera.zoom;

  for (let r = minR; r <= maxR; r++) {
    const xOffset = (r * SQRT3 * HEX_SIZE) / 2;
    const minQ = Math.floor((topLeft.x - xOffset) / (SQRT3 * HEX_SIZE)) - 2;
    const maxQ = Math.ceil((botRight.x - xOffset) / (SQRT3 * HEX_SIZE)) + 2;
    for (let q = minQ; q <= maxQ; q++) {
      if (worldHexes.has(hexKey(q, r))) continue;
      const p = axialToPixel(q, r);
      traceHexPath(ctx, p.x, p.y, HEX_SIZE - 1);
      ctx.stroke();
    }
  }

  // Subtle rhumb/compass lines from origin (0,0)
  ctx.strokeStyle = 'rgba(232, 196, 104, 0.045)';
  ctx.lineWidth = 1 / camera.zoom;
  for (let a = 0; a < 12; a++) {
    const ang = (a * Math.PI) / 6;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(ang) * 2400, Math.sin(ang) * 2400);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(0, 0, 260 + Math.sin(time * 0.0008) * 4, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawBiomeDetail(c, x, y, biome, seed, isFog) {
  if (isFog) return;
  c.save();
  c.globalAlpha = 0.42;

  if (biome === 'forest') {
    c.fillStyle = '#3ca374';
    for (let i = 0; i < 3; i++) {
      const ox = (i - 1) * 14 + (seed - 0.5) * 8;
      const oy = (i % 2 === 0 ? -6 : 8) + (seed - 0.5) * 5;
      c.beginPath();
      c.moveTo(x + ox, y + oy - 11);
      c.lineTo(x + ox - 6, y + oy + 2);
      c.lineTo(x + ox + 6, y + oy + 2);
      c.closePath();
      c.fill();
    }
  } else if (biome === 'mountain') {
    c.fillStyle = '#64748b';
    c.beginPath();
    c.moveTo(x - 16, y + 12);
    c.lineTo(x - 4, y - 14);
    c.lineTo(x + 9, y + 12);
    c.closePath();
    c.fill();
    c.fillStyle = '#e2e8f0';
    c.beginPath();
    c.moveTo(x - 4, y - 14);
    c.lineTo(x - 8, y - 5);
    c.lineTo(x + 1, y - 5);
    c.closePath();
    c.fill();
    c.fillStyle = '#475569';
    c.beginPath();
    c.moveTo(x + 1, y + 14);
    c.lineTo(x + 12, y - 6);
    c.lineTo(x + 22, y + 14);
    c.closePath();
    c.fill();
  } else if (biome === 'volcano') {
    c.fillStyle = '#7f1d1d';
    c.beginPath();
    c.moveTo(x - 15, y + 11);
    c.lineTo(x - 2, y - 13);
    c.lineTo(x + 14, y + 11);
    c.closePath();
    c.fill();
    c.strokeStyle = '#fb923c';
    c.lineWidth = 1.6;
    c.beginPath();
    c.moveTo(x - 2, y - 11);
    c.lineTo(x + 1, y - 2);
    c.lineTo(x - 3, y + 6);
    c.stroke();
  } else if (biome === 'desert') {
    c.strokeStyle = '#d4a359';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(x - 20, y + 4);
    c.quadraticCurveTo(x - 4, y - 8, x + 18, y + 4);
    c.moveTo(x - 14, y + 13);
    c.quadraticCurveTo(x + 4, y + 3, x + 20, y + 13);
    c.stroke();
  } else if (biome === 'coast') {
    c.strokeStyle = '#38bdf8';
    c.lineWidth = 1.2;
    c.beginPath();
    c.arc(x - 8, y + 4, 9, Math.PI * 1.1, Math.PI * 1.9);
    c.stroke();
    c.beginPath();
    c.arc(x + 9, y + 10, 8, Math.PI * 1.1, Math.PI * 1.9);
    c.stroke();
  }
  c.restore();
}

function drawCitadel(c, x, y, city, isFog, isDimmed, time) {
  c.save();
  if (isDimmed) c.globalAlpha = 0.25;
  const pop = city.population || 1;
  const color = isFog ? '#64748b' : city.color || '#e8c468';

  // Soft golden aura under illuminated cities
  if (!isFog) {
    const auraR = city.isCapital ? 42 : 30 + pop;
    const aura = c.createRadialGradient(x, y - 4, 4, x, y - 4, auraR);
    if (city.status === 'needs_input') {
      const pulse = 0.28 + Math.sin(time * 0.007) * 0.14;
      aura.addColorStop(0, `rgba(239, 68, 68, ${pulse + 0.25})`);
      aura.addColorStop(1, 'rgba(239, 68, 68, 0)');
    } else if (city.status === 'working') {
      aura.addColorStop(0, 'rgba(52, 211, 153, 0.32)');
      aura.addColorStop(1, 'rgba(52, 211, 153, 0)');
    } else {
      aura.addColorStop(0, 'rgba(232, 196, 104, 0.28)');
      aura.addColorStop(1, 'rgba(232, 196, 104, 0)');
    }
    c.fillStyle = aura;
    c.beginPath();
    c.arc(x, y - 4, auraR, 0, Math.PI * 2);
    c.fill();
  }

  // City pedestal ring
  c.fillStyle = isFog ? 'rgba(30, 35, 42, 0.9)' : 'rgba(10, 16, 26, 0.88)';
  c.strokeStyle = city.status === 'needs_input' ? '#ef4444' : color;
  c.lineWidth = city.isCapital ? 2.4 : 1.7;
  c.beginPath();
  c.ellipse(x, y + 7, city.isCapital ? 24 : 19, city.isCapital ? 10 : 8, 0, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  // Citadel towers (scaled by population tier)
  const wallFill = isFog ? '#2a303a' : '#1f2b3d';
  const roofFill = isFog ? '#475569' : color;

  // Outer curtain walls for pop >= 3
  if (pop >= 3) {
    c.fillStyle = wallFill;
    c.strokeStyle = isFog ? '#475569' : 'rgba(255, 243, 196, 0.45)';
    c.lineWidth = 1;
    // Left tower
    c.fillRect(x - 16, y - 10, 8, 16);
    c.strokeRect(x - 16, y - 10, 8, 16);
    // Right tower
    c.fillRect(x + 8, y - 10, 8, 16);
    c.strokeRect(x + 8, y - 10, 8, 16);
    // Turret roofs
    c.fillStyle = roofFill;
    c.beginPath();
    c.moveTo(x - 18, y - 10);
    c.lineTo(x - 12, y - 17);
    c.lineTo(x - 6, y - 10);
    c.closePath();
    c.fill();
    c.beginPath();
    c.moveTo(x + 6, y - 10);
    c.lineTo(x + 12, y - 17);
    c.lineTo(x + 18, y - 10);
    c.closePath();
    c.fill();
  }

  // Central Keep / Spire
  const keepW = city.isCapital ? 16 : 13;
  const keepH = city.isCapital ? 28 : pop >= 5 ? 23 : 18;
  c.fillStyle = isFog ? '#333a45' : '#26354c';
  c.strokeStyle = isFog ? '#64748b' : '#f3d586';
  c.lineWidth = 1.2;
  c.fillRect(x - keepW / 2, y + 6 - keepH, keepW, keepH);
  c.strokeRect(x - keepW / 2, y + 6 - keepH, keepW, keepH);

  // Spire roof
  c.fillStyle = roofFill;
  c.beginPath();
  c.moveTo(x - keepW / 2 - 2, y + 6 - keepH);
  c.lineTo(x, y + 6 - keepH - (city.isCapital ? 14 : 9));
  c.lineTo(x + keepW / 2 + 2, y + 6 - keepH);
  c.closePath();
  c.fill();

  // Warm illuminated windows (for active cities)
  if (!isFog) {
    c.fillStyle = '#fde68a';
    c.fillRect(x - 2, y + 6 - keepH + 5, 4, 4);
    if (keepH >= 20) {
      c.fillRect(x - 2, y + 6 - keepH + 12, 4, 4);
    }
  }

  // Capital Star Crown
  if (city.isCapital && !isFog) {
    drawStar(c, x, y + 6 - keepH - 20, 5, 6.5, 3, '#fff3c4', '#b88628');
  }

  // Optional crisp project icon badge if repo has one
  if (city.iconUrl && !isFog) {
    const img = getCachedImage(city.iconUrl);
    if (img) {
      c.save();
      c.beginPath();
      c.arc(x + 17, y - 16, 9, 0, Math.PI * 2);
      c.fillStyle = '#090e17';
      c.fill();
      c.clip();
      c.drawImage(img, x + 8, y - 25, 18, 18);
      c.restore();
      c.strokeStyle = '#e8c468';
      c.lineWidth = 1.2;
      c.beginPath();
      c.arc(x + 17, y - 16, 9, 0, Math.PI * 2);
      c.stroke();
    }
  }

  // Alert Banner Floating Above City
  if (!isFog && (city.status === 'needs_input' || city.status === 'needs_attention')) {
    const bob = Math.sin(time * 0.006) * 2.5;
    const isUrgent = city.status === 'needs_input';
    const badgeY = y - keepH - (city.isCapital ? 34 : 24) + bob;
    const label = isUrgent ? '⚔ INPUT NEEDED' : '★ REVIEW READY';
    c.font = '700 9.5px -apple-system, BlinkMacSystemFont, sans-serif';
    const tw = c.measureText(label).width + 14;

    roundRect(c, x - tw / 2, badgeY - 10, tw, 18, 9);
    c.fillStyle = isUrgent ? 'rgba(220, 38, 38, 0.94)' : 'rgba(217, 119, 6, 0.92)';
    c.fill();
    c.strokeStyle = isUrgent ? '#fecaca' : '#fde68a';
    c.lineWidth = 1.1;
    c.stroke();

    c.fillStyle = '#fff';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(label, x, badgeY - 1);
  }

  c.restore();
}

function drawCityNameplate(c, x, y, city, isFog, isDimmed, isSelected) {
  c.save();
  if (isDimmed) c.globalAlpha = 0.25;

  const title = city.displayName || city.name;
  c.font = '700 11.5px "Palatino Linotype", Georgia, serif';
  const titleW = c.measureText(title).width;

  const hasYields = !isFog && (city.commits7d > 0 || city.dirtyCount > 0 || city.liveAgents.length > 0);
  const yieldParts = [];
  if (city.commits7d > 0) yieldParts.push(`⚙${city.commits7d}`);
  if (city.dirtyCount > 0) yieldParts.push(`🔥${city.dirtyCount}`);
  if (city.liveAgents.length > 0) yieldParts.push(`◈${city.liveAgents.length}`);
  const yieldStr = yieldParts.join(' ');
  c.font = '600 9.5px "SF Mono", Menlo, monospace';
  const yieldW = hasYields ? c.measureText(yieldStr).width + 10 : 0;

  const plateW = Math.max(92, 28 + titleW + yieldW + 14);
  const plateH = 24;
  const px = x - plateW / 2;
  const py = y + 18;

  // Nameplate pill
  roundRect(c, px, py, plateW, plateH, 12);
  c.fillStyle = isFog
    ? 'rgba(15, 19, 25, 0.86)'
    : isSelected
      ? 'rgba(22, 32, 48, 0.98)'
      : 'rgba(9, 14, 22, 0.92)';
  c.fill();

  c.strokeStyle = isSelected
    ? '#fff3c4'
    : city.status === 'needs_input'
      ? '#ef4444'
      : city.status === 'needs_attention'
        ? '#fbbf24'
        : isFog
          ? 'rgba(148, 163, 184, 0.28)'
          : city.color || '#e8c468';
  c.lineWidth = isSelected ? 2 : 1.3;
  c.stroke();

  // Left population badge circle
  c.beginPath();
  c.arc(px + 12, py + plateH / 2, 9.5, 0, Math.PI * 2);
  c.fillStyle = isFog
    ? '#334155'
    : city.isCapital
      ? '#e8c468'
      : city.color || '#e8c468';
  c.fill();

  c.fillStyle = isFog ? '#cbd5e1' : '#090d14';
  c.font = '800 10px "SF Mono", Menlo, monospace';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(String(city.population || 1), px + 12, py + plateH / 2 + 0.5);

  // City title
  c.fillStyle = isFog ? '#94a3b8' : '#f8fafc';
  c.font = '700 11.5px "Palatino Linotype", Georgia, serif';
  c.textAlign = 'left';
  c.fillText(title, px + 26, py + plateH / 2 + 0.5);

  // Compact yields on right
  if (hasYields) {
    c.fillStyle = '#e8c468';
    c.font = '600 9.5px "SF Mono", Menlo, monospace';
    c.textAlign = 'right';
    c.fillText(yieldStr, px + plateW - 8, py + plateH / 2 + 0.5);
  }

  c.restore();
}

function drawAgentUnit(c, unit, isDimmed, time) {
  const { agent, wx, wy } = unit;
  c.save();
  if (isDimmed) c.globalAlpha = 0.25;

  const statusColor =
    agent.status === 'needs_input'
      ? '#ef4444'
      : agent.status === 'needs_attention'
        ? '#fbbf24'
        : agent.status === 'working'
          ? '#34d399'
          : '#94a3b8';

  // Animated pulse ring for working or waiting units
  if (agent.status === 'working' || agent.status === 'needs_input') {
    const pulse = (time * 0.0022) % 1;
    c.beginPath();
    c.arc(wx, wy, 15 + pulse * 14, 0, Math.PI * 2);
    c.strokeStyle = statusColor;
    c.globalAlpha = (isDimmed ? 0.25 : 1) * (1 - pulse) * 0.65;
    c.lineWidth = 2;
    c.stroke();
    c.globalAlpha = isDimmed ? 0.25 : 1;
  }

  // Classic Civ Unit Shield Circle
  c.beginPath();
  c.arc(wx, wy, 15, 0, Math.PI * 2);
  c.fillStyle = '#0b121e';
  c.fill();
  c.lineWidth = 2.4;
  c.strokeStyle = statusColor;
  c.stroke();

  // Inner tool icon or provider monogram
  const iconImg = getCachedImage(agent.toolIconUrl);
  if (iconImg) {
    c.save();
    c.beginPath();
    c.arc(wx, wy, 11.5, 0, Math.PI * 2);
    c.clip();
    c.drawImage(iconImg, wx - 11.5, wy - 11.5, 23, 23);
    c.restore();
  } else {
    c.fillStyle = '#f8fafc';
    c.font = '800 10px -apple-system, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const glyph = (agent.provider || agent.name || 'A').slice(0, 2).toUpperCase();
    c.fillText(glyph, wx, wy + 0.5);
  }

  // Tiny status dot at bottom-right of shield
  c.beginPath();
  c.arc(wx + 11, wy + 11, 4.2, 0, Math.PI * 2);
  c.fillStyle = statusColor;
  c.fill();
  c.strokeStyle = '#061019';
  c.lineWidth = 1.4;
  c.stroke();

  c.restore();
}

function drawStar(c, cx, cy, spikes, outerR, innerR, fill, stroke) {
  let rot = (Math.PI / 2) * 3;
  const step = Math.PI / spikes;
  c.beginPath();
  c.moveTo(cx, cy - outerR);
  for (let i = 0; i < spikes; i++) {
    c.lineTo(cx + Math.cos(rot) * outerR, cy + Math.sin(rot) * outerR);
    rot += step;
    c.lineTo(cx + Math.cos(rot) * innerR, cy + Math.sin(rot) * innerR);
    rot += step;
  }
  c.closePath();
  c.fillStyle = fill;
  c.fill();
  c.strokeStyle = stroke;
  c.lineWidth = 1;
  c.stroke();
}

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.lineTo(x + w - r, y);
  c.quadraticCurveTo(x + w, y, x + w, y + r);
  c.lineTo(x + w, y + h - r);
  c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  c.lineTo(x + r, y + h);
  c.quadraticCurveTo(x, y + h, x, y + h - r);
  c.lineTo(x, y + r);
  c.quadraticCurveTo(x, y, x + r, y);
  c.closePath();
}

function drawMainWorld(time) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Smooth camera glide
  camera.x += (camera.targetX - camera.x) * 0.14;
  camera.y += (camera.targetY - camera.y) * 0.14;
  camera.zoom += (camera.targetZoom - camera.zoom) * 0.14;

  drawOceanBackground(w, h, time);

  if (!worldData) return;
  const visibleSet = new Set(getVisibleCities().map((c) => c.id));

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-camera.x, -camera.y);

  // 1. Draw Terrain Hexes
  for (const hex of worldHexes.values()) {
    const p = axialToPixel(hex.q, hex.r);
    const city = hex.ownerCity;
    const isFog = Boolean(city && city.visibility === 'fog' && !revealFog);
    const isDimmed = Boolean(city && !visibleSet.has(city.id));
    const seed = hashPair(hex.q, hex.r);

    ctx.save();
    if (isDimmed) ctx.globalAlpha = 0.22;

    traceHexPath(ctx, p.x, p.y, HEX_SIZE - 1);
    if (isFog) {
      ctx.fillStyle = FOG_HEX_FILL;
      ctx.fill();
      ctx.strokeStyle = FOG_HEX_STROKE;
      ctx.lineWidth = 1;
      ctx.stroke();

      // Subtle parchment cloud mist swirls on Fog of War hexes
      ctx.fillStyle = 'rgba(148, 163, 184, 0.055)';
      ctx.beginPath();
      ctx.arc(p.x - 10, p.y - 6, 18, 0, Math.PI * 2);
      ctx.arc(p.x + 12, p.y + 4, 15, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const style = BIOME_STYLES[hex.biome] || BIOME_STYLES.plains;
      const g = ctx.createLinearGradient(p.x, p.y - HEX_SIZE, p.x, p.y + HEX_SIZE);
      g.addColorStop(0, style.top);
      g.addColorStop(1, style.bottom);
      ctx.fillStyle = g;
      ctx.fill();

      // Territory cultural tint inside owned tiles
      if (city) {
        ctx.fillStyle = city.borderFill || 'rgba(232, 196, 104, 0.18)';
        ctx.fill();
      }

      ctx.strokeStyle = hex.isWilderness
        ? 'rgba(56, 189, 248, 0.10)'
        : 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 1;
      ctx.stroke();

      if (!hex.isCenter) {
        drawBiomeDetail(ctx, p.x, p.y, hex.biome, seed, false);
      }
    }
    ctx.restore();
  }

  // 2. Draw Empire Cultural Perimeter Borders (only outer edges of each city's cluster!)
  for (const hex of worldHexes.values()) {
    const city = hex.ownerCity;
    if (!city) continue;
    const isFog = city.visibility === 'fog' && !revealFog;
    const isDimmed = !visibleSet.has(city.id);
    const p = axialToPixel(hex.q, hex.r);

    ctx.save();
    if (isDimmed) ctx.globalAlpha = 0.2;
    const isSelected = selectedCityId === city.id;
    let strokeColor = isFog ? 'rgba(148, 163, 184, 0.35)' : city.color || '#e8c468';
    if (!isFog && city.status === 'needs_input') {
      strokeColor = `rgba(239, 68, 68, ${0.7 + Math.sin(time * 0.008) * 0.3})`;
    } else if (!isFog && city.status === 'needs_attention') {
      strokeColor = '#fbbf24';
    } else if (isSelected) {
      strokeColor = '#fff3c4';
    }

    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = isSelected ? 3.5 : city.status === 'needs_input' ? 3.2 : isFog ? 1.3 : 2.5;
    if (isFog) ctx.setLineDash([5, 5]);
    ctx.lineCap = 'round';

    // Map each of the 6 neighbors to its matching pointy-top hex edge corner indices:
    // corners start at -30° (0=NE-E, 1=SE-E, 2=S, 3=SW-W, 4=NW-W, 5=N)
    const DIR_TO_EDGE = [
      [0, 1], // (+1,  0) East
      [5, 0], // (+1, -1) North-East
      [4, 5], // ( 0, -1) North-West
      [3, 4], // (-1,  0) West
      [2, 3], // (-1, +1) South-West
      [1, 2], // ( 0, +1) South-East
    ];
    for (let d = 0; d < 6; d++) {
      const nb = worldHexes.get(hexKey(hex.q + HEX_DIRS[d].q, hex.r + HEX_DIRS[d].r));
      if (nb && nb.ownerCityId === city.id) continue;
      const [cA, cB] = DIR_TO_EDGE[d];
      const ptA = hexCorner(p.x, p.y, HEX_SIZE - 2.5, cA);
      const ptB = hexCorner(p.x, p.y, HEX_SIZE - 2.5, cB);
      ctx.beginPath();
      ctx.moveTo(ptA.x, ptA.y);
      ctx.lineTo(ptB.x, ptB.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 3. Draw Trade Routes between Active Cities
  for (const route of worldData.tradeRoutes || []) {
    if (!visibleSet.has(route.from) || !visibleSet.has(route.to)) continue;
    const p1 = axialToPixel(route.fromCoord.q, route.fromCoord.r);
    const p2 = axialToPixel(route.toCoord.q, route.toCoord.r);
    const midX = (p1.x + p2.x) / 2 + (p2.y - p1.y) * 0.14;
    const midY = (p1.y + p2.y) / 2 - (p2.x - p1.x) * 0.14;

    ctx.save();
    ctx.strokeStyle = route.active ? 'rgba(232, 196, 104, 0.48)' : 'rgba(232, 196, 104, 0.2)';
    ctx.lineWidth = route.active ? 2 : 1.3;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.quadraticCurveTo(midX, midY, p2.x, p2.y);
    ctx.stroke();

    // Animated golden trade caravan dot
    if (route.active) {
      const t = (time * 0.00028) % 1;
      const inv = 1 - t;
      const gx = inv * inv * p1.x + 2 * inv * t * midX + t * t * p2.x;
      const gy = inv * inv * p1.y + 2 * inv * t * midY + t * t * p2.y;
      ctx.setLineDash([]);
      ctx.fillStyle = '#fff3c4';
      ctx.shadowColor = '#e8c468';
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.arc(gx, gy, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // 4. Draw Citadels
  for (const city of worldData.cities) {
    const p = axialToPixel(city.q, city.r);
    const isFog = city.visibility === 'fog' && !revealFog;
    const isDimmed = !visibleSet.has(city.id);
    drawCitadel(ctx, p.x, p.y, city, isFog, isDimmed, time);
  }

  // 5. Draw Live Agent Units stationed around cities
  for (const unit of unitPositions) {
    const isDimmed = !visibleSet.has(unit.city.id);
    drawAgentUnit(ctx, unit, isDimmed, time);
  }

  // 6. Draw City Nameplates on top so labels are always crisp and legible
  for (const city of worldData.cities) {
    const p = axialToPixel(city.q, city.r);
    const isFog = city.visibility === 'fog' && !revealFog;
    const isDimmed = !visibleSet.has(city.id);
    const isSelected = selectedCityId === city.id;
    drawCityNameplate(ctx, p.x, p.y, city, isFog, isDimmed, isSelected);
  }

  ctx.restore();

  drawMinimap(time);
}

function drawMinimap(time) {
  if (!miniCanvas || !worldData) return;
  const mw = miniCanvas.width;
  const mh = miniCanvas.height;
  miniCtx.clearRect(0, 0, mw, mh);
  miniCtx.fillStyle = '#050d16';
  miniCtx.fillRect(0, 0, mw, mh);

  const pad = 160;
  const minX = cityBounds.minX - pad;
  const maxX = cityBounds.maxX + pad;
  const minY = cityBounds.minY - pad;
  const maxY = cityBounds.maxY + pad;
  const scale = Math.min(mw / Math.max(1, maxX - minX), mh / Math.max(1, maxY - minY));
  const ox = (mw - (maxX - minX) * scale) / 2 - minX * scale;
  const oy = (mh - (maxY - minY) * scale) / 2 - minY * scale;

  for (const hex of worldHexes.values()) {
    const p = axialToPixel(hex.q, hex.r);
    const mx = p.x * scale + ox;
    const my = p.y * scale + oy;
    const isFog = hex.ownerCity && hex.ownerCity.visibility === 'fog' && !revealFog;
    miniCtx.fillStyle = hex.ownerCity
      ? isFog
        ? '#262b33'
        : hex.ownerCity.color
      : '#162838';
    miniCtx.globalAlpha = hex.ownerCity ? (isFog ? 0.5 : 0.45) : 0.35;
    miniCtx.beginPath();
    miniCtx.arc(mx, my, Math.max(2, HEX_SIZE * scale * 0.8), 0, Math.PI * 2);
    miniCtx.fill();
  }
  miniCtx.globalAlpha = 1;

  for (const city of worldData.cities) {
    const p = axialToPixel(city.q, city.r);
    const mx = p.x * scale + ox;
    const my = p.y * scale + oy;
    const isUrgent = city.status === 'needs_input';
    miniCtx.fillStyle = isUrgent ? '#ef4444' : city.visibility === 'fog' && !revealFog ? '#64748b' : '#fff3c4';
    miniCtx.beginPath();
    miniCtx.arc(mx, my, city.isCapital ? 3.5 : 2.6, 0, Math.PI * 2);
    miniCtx.fill();
    if (isUrgent) {
      miniCtx.strokeStyle = `rgba(239, 68, 68, ${0.5 + Math.sin(time * 0.01) * 0.45})`;
      miniCtx.lineWidth = 1.5;
      miniCtx.beginPath();
      miniCtx.arc(mx, my, 7, 0, Math.PI * 2);
      miniCtx.stroke();
    }
  }

  // Camera viewport box on minimap
  const tl = screenToWorld(0, 0);
  const br = screenToWorld(canvas.clientWidth, canvas.clientHeight);
  miniCtx.strokeStyle = '#e8c468';
  miniCtx.lineWidth = 1.2;
  miniCtx.strokeRect(
    tl.x * scale + ox,
    tl.y * scale + oy,
    (br.x - tl.x) * scale,
    (br.y - tl.y) * scale
  );
}

// ==================== HIT TESTING ====================
function hitTest(screenX, screenY) {
  if (!worldData) return null;
  const pt = screenToWorld(screenX, screenY);

  // 1. Check stationed agent units first
  for (const unit of unitPositions) {
    const dx = pt.x - unit.wx;
    const dy = pt.y - unit.wy;
    if (dx * dx + dy * dy <= 18 * 18) {
      return { kind: 'unit', city: unit.city, unit };
    }
  }

  // 2. Check city center + nameplate hit box
  for (const city of worldData.cities) {
    const p = axialToPixel(city.q, city.r);
    const dx = pt.x - p.x;
    const dy = pt.y - p.y;
    if (dx * dx + dy * dy <= (HEX_SIZE * 0.9) ** 2 || (Math.abs(dx) <= 72 && dy >= 12 && dy <= 44)) {
      return { kind: 'city', city };
    }
  }

  // 3. Check owned territory hex
  for (const hex of worldHexes.values()) {
    if (!hex.ownerCity) continue;
    const p = axialToPixel(hex.q, hex.r);
    const dx = pt.x - p.x;
    const dy = pt.y - p.y;
    if (dx * dx + dy * dy <= (HEX_SIZE * 0.78) ** 2) {
      return { kind: 'city', city: hex.ownerCity };
    }
  }

  return null;
}

// ==================== HUD, ADVISOR & CITY INSPECTOR ====================
function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cleanPreview(str) {
  return String(str ?? '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*`~#]+/g, '')
    .replace(/(^|\s)_+|_+(\s|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function syncTopbarHeight() {
  const bar = document.querySelector('.civ-topbar');
  if (!bar) return;
  const h = Math.ceil(bar.getBoundingClientRect().height);
  document.documentElement.style.setProperty('--topbar-h', `${h}px`);
}

function relativeTime(ts) {
  if (!ts) return 'never';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const m = Math.floor(diffSec / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return `${Math.floor(d / 30)}mo ago`;
}

function showToast(msg) {
  const el = $('#civ-toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

function renderTopBar() {
  if (!worldData) return;
  const e = worldData.empire;
  $('#empire-turn').textContent = `TURN ${e.turn} · ${e.dateLabel.toUpperCase()}`;
  $('#y-cities').textContent = `${e.illuminatedCities}/${e.totalCities}`;
  $('#y-agents').textContent = String(e.totalAgents);
  $('#y-commits').textContent = String(e.commits7d);
  $('#y-dirty').textContent = String(e.dirtyFiles);

  const alertTotal = (e.needsInputCities || 0) + (e.needsAttentionCities || 0);
  const alertBtn = $('#yield-alerts-btn');
  $('#y-alerts').textContent = String(alertTotal);
  alertBtn.classList.toggle('hidden', alertTotal === 0);

  $('#btn-toggle-fog').classList.toggle('active', revealFog);
  $('#btn-toggle-fog').innerHTML = revealFog ? '<span>☀ Fog Off</span>' : '<span>☁ Fog</span>';
  $('#btn-demo').classList.toggle('active', demoMode);
  renderNextMoveDock();
}

function renderNextMoveDock() {
  const moves = worldData?.nextMoves || [];
  const badge = $('#next-count-badge');
  if (badge) badge.textContent = String(moves.length);

  const dock = $('#next-move-dock');
  if (!dock) return;
  if (moves.length === 0) {
    dock.classList.add('hidden');
    return;
  }
  dock.classList.remove('hidden');
  if (nextMoveCursor >= moves.length) nextMoveCursor = 0;
  const current = moves[nextMoveCursor];
  $('#nm-kicker').textContent = `${current.badge || 'NEXT MOVE'} · ${nextMoveCursor + 1} OF ${moves.length}`;
  $('#nm-title').textContent = `${current.cityName}: ${cleanPreview(current.title)}`;
}

function renderNextBriefingModal() {
  const body = $('#next-briefing-body');
  if (!body || !worldData) return;
  const moves = worldData.nextMoves || [];
  if (moves.length === 0) {
    body.innerHTML = `<div class="commit-item" style="color:var(--text-muted)">Your empire is completely clear — click any city to pin a custom next step!</div>`;
    return;
  }

  const doNow = moves.filter((m) => m.priority <= 2);
  const planned = moves.filter((m) => m.priority === 3 || m.priority === 4 || m.priority === 7);
  const momentum = moves.filter((m) => m.priority === 5 || m.priority === 6);

  const renderGroup = (title, items) => {
    if (!items.length) return '';
    return `
      <div>
        <div class="nb-group-title">${esc(title)} (${items.length})</div>
        <div class="nb-list">
          ${items
            .map(
              (m) => `
            <div class="nb-item cat-${esc(m.category)}" data-briefing-city="${esc(m.cityId)}">
              <div class="nb-left">
                <div class="nb-top">
                  <span class="nb-city">${m.isCapital ? '👑 ' : ''}${esc(m.cityName)}</span>
                  <span class="nb-badge">${esc(m.badge)}</span>
                  ${m.branch ? `<span style="font-family:var(--mono);font-size:10px;color:var(--cyan);">⎇ ${esc(m.branch)}</span>` : ''}
                </div>
                <div class="nb-title">${esc(cleanPreview(m.title))}</div>
                ${m.detail ? `<div class="nb-detail">${esc(cleanPreview(m.detail))}</div>` : ''}
              </div>
              <button class="civ-btn civ-btn-gold" type="button" data-briefing-city="${esc(m.cityId)}">Go ↗</button>
            </div>`
            )
            .join('')}
        </div>
      </div>
    `;
  };

  body.innerHTML =
    renderGroup('⚡ Action Required Now', doNow) +
    renderGroup('🧭 Pinned Next Steps & Open Checklists', planned) +
    renderGroup('🔥 Uncommitted Work & Active Momentum', momentum);
}

function cycleNextMove() {
  const moves = worldData?.nextMoves || [];
  if (!moves.length) {
    showToast('No pending moves — all clear!');
    return;
  }
  const targetMove = moves[nextMoveCursor % moves.length];
  nextMoveCursor = (nextMoveCursor + 1) % moves.length;
  renderNextMoveDock();
  const city = worldData.cities.find((c) => c.id === targetMove.cityId);
  if (city) {
    openCityInspector(city.id);
    focusCameraOnCity(city, 1.25);
  }
}

function renderAdvisorStack() {
  const stack = $('#advisor-stack');
  if (!worldData) {
    stack.innerHTML = '';
    return;
  }
  // Hide advisor stack when City Inspector is open on right side so they never overlap
  if (selectedCityId) {
    stack.innerHTML = '';
    return;
  }

  const alerts = [];
  for (const city of worldData.cities) {
    for (const agent of city.liveAgents || []) {
      if (agent.status === 'needs_input' || agent.status === 'needs_attention') {
        alerts.push({ city, agent });
      }
    }
  }

  if (alerts.length === 0) {
    stack.innerHTML = '';
    return;
  }

  stack.innerHTML = alerts
    .slice(0, 3)
    .map(({ city, agent }) => {
      const isUrgent = agent.status === 'needs_input';
      const msg = agent.pendingPrompt?.question || agent.attentionReason || agent.currentStep || 'Agent awaiting command';
      const cmd = agent.pendingPrompt?.command || '';
      return `
        <div class="advisor-card ${isUrgent ? '' : 'review'}">
          <div class="advisor-top">
            <span class="advisor-badge">${isUrgent ? '⚔ Military Advisor · Input' : '★ Science Advisor · Review'}</span>
            <button class="advisor-city-btn" data-jump-city="${esc(city.id)}">Locate ↗</button>
          </div>
          <div class="advisor-title">${esc(city.displayName)} · ${esc(agent.name)}</div>
          <div class="advisor-msg">${esc(cleanPreview(msg))}</div>
          ${cmd ? `<div class="advisor-cmd">$ ${esc(cmd)}</div>` : ''}
          ${
            isUrgent
              ? `<div class="advisor-actions">
                  <button class="btn-approve" data-quick-respond="${esc(agent.id)}" data-action="approve" data-req="${esc(agent.pendingPrompt?.requestId || '')}">✓ Approve</button>
                  <button class="btn-deny" data-quick-respond="${esc(agent.id)}" data-action="deny" data-req="${esc(agent.pendingPrompt?.requestId || '')}">✕ Deny</button>
                </div>`
              : `<div class="advisor-actions">
                  <button class="civ-btn full-btn" data-jump-city="${esc(city.id)}">Inspect City</button>
                </div>`
          }
        </div>
      `;
    })
    .join('');
}

function openCityInspector(cityId) {
  selectedCityId = cityId;
  tooltipEl.classList.add('hidden');
  renderAdvisorStack();
  renderCityInspector();
}

function closeCityInspector() {
  selectedCityId = null;
  $('#city-inspector').classList.add('hidden');
  renderAdvisorStack();
}

function renderCityInspector() {
  const panel = $('#city-inspector');
  if (!selectedCityId || !worldData) {
    panel.classList.add('hidden');
    return;
  }
  const city = worldData.cities.find((c) => c.id === selectedCityId);
  if (!city) {
    closeCityInspector();
    return;
  }

  panel.classList.remove('hidden');
  const biomeLabel = (BIOME_STYLES[city.biome] || BIOME_STYLES.plains).label;
  $('#insp-name').textContent = city.displayName || city.name;
  $('#insp-pop').textContent = String(city.population || 1);
  $('#insp-meta').textContent = `${city.tier} · ${city.era} · ${biomeLabel}`;

  const crestEl = $('#insp-crest');
  if (city.iconUrl) {
    crestEl.innerHTML = `<img src="${esc(city.iconUrl)}" alt="" />`;
  } else {
    crestEl.textContent = city.isCapital ? '👑' : city.visibility === 'fog' ? '☁' : '🏛';
  }
  crestEl.style.borderColor = city.color || '#e8c468';

  const visLabel =
    city.visibility === 'illuminated'
      ? 'Illuminated Territory'
      : city.visibility === 'explored'
        ? 'Explored Borderland'
        : 'Fog of War (Dormant)';

  const agentsHtml =
    (city.liveAgents || []).length > 0
      ? city.liveAgents
          .map((a) => {
            const isUrgent = a.status === 'needs_input';
            const stepText = a.pendingPrompt?.question || a.attentionReason || a.currentTask || a.currentStep || 'Idle';
            const cmd = a.pendingPrompt?.command || '';
            return `
              <div class="unit-card ${esc(a.status)}">
                <div class="unit-header">
                  <div class="unit-left">
                    ${a.toolIconUrl ? `<img class="unit-avatar" src="${esc(a.toolIconUrl)}" alt="" />` : ''}
                    <span class="unit-name">${esc(a.name)}</span>
                  </div>
                  <div style="display:flex;align-items:center;gap:6px;">
                    <span class="unit-status ${esc(a.status)}">${esc(a.status.replace('_', ' '))}</span>
                    <button class="civ-btn" style="height:22px;padding:0 7px;font-size:10px;" data-focus-agent="${esc(a.id)}">↗ IDE</button>
                  </div>
                </div>
                <div class="unit-step">${esc(cleanPreview(stepText))}</div>
                ${cmd ? `<div class="advisor-cmd">$ ${esc(cmd)}</div>` : ''}
                ${
                  isUrgent
                    ? `<div class="unit-btn-row">
                        <button class="btn-approve" data-quick-respond="${esc(a.id)}" data-action="approve" data-req="${esc(a.pendingPrompt?.requestId || '')}">✓ Approve</button>
                        <button class="btn-deny" data-quick-respond="${esc(a.id)}" data-action="deny" data-req="${esc(a.pendingPrompt?.requestId || '')}">✕ Deny</button>
                      </div>`
                    : ''
                }
                <form class="unit-steer-form" data-steer-agent="${esc(a.id)}">
                  <input class="unit-steer-input" type="text" placeholder="Send order to ${esc(a.name)}…" />
                  <button class="civ-btn" type="submit">Send</button>
                </form>
              </div>
            `;
          })
          .join('')
      : `<div class="commit-item" style="color:var(--text-muted)">No live AI coding units stationed here right now.</div>`;

  const commitsHtml =
    (city.recentCommits || []).length > 0
      ? `<ul class="commit-list">${city.recentCommits
          .map(
            (cm) => `
          <li class="commit-item">
            <span class="commit-hash">${esc(cm.hash)}</span>
            <span class="commit-msg" title="${esc(cm.message)}">${esc(cm.message)}</span>
            <span class="commit-age">${esc(relativeTime(cm.timestamp))}</span>
          </li>`
          )
          .join('')}</ul>`
      : `<div class="commit-item" style="color:var(--text-muted)">${city.hasGit ? 'No recent git commits found.' : 'Not a git repository.'}</div>`;

  const dirtyHtml =
    (city.dirtyFiles || []).length > 0
      ? `<div>
          <div class="insp-section-title"><span>Uncommitted Changes (${city.dirtyCount})</span></div>
          <div class="dirty-list">${esc(city.dirtyFiles.join('\n'))}${city.dirtyCount > city.dirtyFiles.length ? `\n… +${city.dirtyCount - city.dirtyFiles.length} more` : ''}</div>
        </div>`
      : '';

  const handoffsHtml =
    (city.handoffs || []).length > 0
      ? `<div>
          <div class="insp-section-title"><span>Latest Handoff Scrolls</span></div>
          ${city.handoffs
            .map(
              (h) => `
            <div class="commit-item" style="flex-direction:column;align-items:flex-start;gap:3px;">
              <strong style="color:var(--gold-bright);font-size:11.5px;">${esc(h.goal || 'Handoff Note')}</strong>
              <span style="color:#cbd5e1;font-size:11px;white-space:normal;">${esc(h.summary || h.nextSteps || '')}</span>
            </div>`
            )
            .join('')}
        </div>`
      : '';

  const todosHtml =
    (city.openTodos || []).length > 0
      ? `<div>
          <div class="insp-section-title"><span>Open Checklist (${city.openTodos.length})</span></div>
          <ul class="todo-list">${city.openTodos
            .map(
              (t) => `
            <li class="todo-item">
              <span>☐ ${esc(cleanPreview(t.text))}</span>
              <span class="todo-src">${esc(t.source)}</span>
            </li>`
            )
            .join('')}</ul>
        </div>`
      : '';

  const nextMoveHtml = city.nextMove
    ? `<div class="insp-next-card">
        <div class="insp-next-badge">${esc(city.nextMove.badge)}</div>
        <div class="insp-next-title">${esc(cleanPreview(city.nextMove.title))}</div>
        ${city.nextMove.detail ? `<div class="insp-next-detail">${esc(cleanPreview(city.nextMove.detail))}</div>` : ''}
        <form class="insp-pin-form" data-pin-next-step="${esc(city.id)}">
          <input class="unit-steer-input" type="text" value="${esc(city.customNextStep || '')}" placeholder="Pin your own next step so you never forget…" />
          <button class="civ-btn civ-btn-gold" type="submit">Pin</button>
          ${city.customNextStep ? `<button class="civ-btn" type="button" data-clear-next-step="${esc(city.id)}" title="Mark pinned next step done">✓</button>` : ''}
        </form>
      </div>`
    : '';

  $('#insp-body').innerHTML = `
    ${nextMoveHtml}

    <div class="insp-summary">
      ${esc(cleanPreview(city.summary) || 'No description yet.')}
      <div class="insp-path">${esc(city.workspace)}</div>
    </div>

    <div class="insp-badges">
      <span class="insp-tag vis-${esc(city.visibility)}">${esc(visLabel)}</span>
      ${city.branch ? `<span class="insp-tag branch">⎇ ${esc(city.branch)}</span>` : ''}
      ${(city.unpushedCommits || 0) > 0 ? `<span class="insp-tag" style="color:#fde68a;border-color:rgba(251,191,36,0.4);">↑ ${city.unpushedCommits} unpushed</span>` : ''}
      ${(city.techStack || []).map((t) => `<span class="insp-tag">${esc(t)}</span>`).join('')}
    </div>

    <div class="insp-yield-grid">
      <div class="insp-yield-card">
        <div class="insp-yield-num" style="color:var(--gold-bright)">${city.commits7d}</div>
        <div class="insp-yield-lbl">7d Commits</div>
      </div>
      <div class="insp-yield-card">
        <div class="insp-yield-num">${city.commits30d}</div>
        <div class="insp-yield-lbl">30d Commits</div>
      </div>
      <div class="insp-yield-card">
        <div class="insp-yield-num" style="color:var(--green)">${city.liveAgents.length}</div>
        <div class="insp-yield-lbl">Live Units</div>
      </div>
      <div class="insp-yield-card">
        <div class="insp-yield-num" style="color:${city.dirtyCount > 0 ? '#fb923c' : '#94a3b8'}">${city.dirtyCount}</div>
        <div class="insp-yield-lbl">Dirty Files</div>
      </div>
    </div>

    <div>
      <div class="insp-section-title">
        <span>Stationed Units (${city.liveAgents.length})</span>
      </div>
      ${agentsHtml}
    </div>

    ${todosHtml}

    ${dirtyHtml}

    <div>
      <div class="insp-section-title">
        <span>Recent Chronicles</span>
        <span style="font-family:var(--mono);font-size:10px;color:var(--text-muted);">${city.lastCommitAt ? relativeTime(city.lastCommitAt) : ''}</span>
      </div>
      ${commitsHtml}
    </div>

    ${handoffsHtml}
  `;
}

function renderLedgerModal() {
  if (!worldData) return;
  const e = worldData.empire;
  $('#ledger-subtitle').textContent = `${e.totalCities} projects across ${(e.scanDirs || []).join(', ') || 'local workspaces'} · ${e.illuminatedCities} illuminated, ${e.exploredCities} explored, ${e.fogCities} in Fog of War`;

  const rows = worldData.cities
    .map(
      (c) => `
      <tr class="ledger-row" data-ledger-city="${esc(c.id)}">
        <td>
          <div class="ledger-city-name">${c.isCapital ? '👑 ' : ''}${esc(c.displayName)}</div>
          <div class="ledger-city-sub">${esc(cleanPreview(c.summary))}</div>
        </td>
        <td>
          <div style="font-size:11px;font-weight:600;color:var(--gold-bright);">${esc(c.nextMove?.badge || '')}</div>
          <div class="ledger-city-sub">${esc(cleanPreview(c.nextMove?.title || '—'))}</div>
        </td>
        <td><span class="insp-tag vis-${esc(c.visibility)}">${esc(c.visibility)}</span></td>
        <td style="font-family:var(--mono);color:var(--cyan);">${esc(c.branch || '—')}</td>
        <td style="font-family:var(--mono);font-weight:700;color:var(--gold-bright);">${c.commits7d} / ${c.commits30d}</td>
        <td style="font-family:var(--mono);color:${c.dirtyCount > 0 ? '#fb923c' : '#64748b'};">${c.dirtyCount}</td>
        <td style="font-family:var(--mono);color:var(--text-muted);">${esc(relativeTime(c.latestActivityAt))}</td>
      </tr>`
    )
    .join('');

  $('#ledger-table-wrap').innerHTML = `
    <table class="ledger-table">
      <thead>
        <tr>
          <th>City / Project</th>
          <th>Recommended Next Move</th>
          <th>Territory</th>
          <th>Branch</th>
          <th>Commits (7d/30d)</th>
          <th>Dirty</th>
          <th>Last Activity</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

// ==================== API & WEBSOCKET ====================
async function loadProjectMap(refresh = false) {
  if (demoMode) {
    worldData = buildDemoEmpire();
    rebuildWorldGeometry();
    if (!camera.initialized) {
      fitCameraToEmpire(true);
      camera.initialized = true;
    }
    renderTopBar();
    renderAdvisorStack();
    if (selectedCityId) renderCityInspector();
    return;
  }

  try {
    const resp = await fetch(`/api/projects/map${refresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    realWorldData = data;
    worldData = data;
    rebuildWorldGeometry();
    if (!camera.initialized) {
      fitCameraToEmpire(true);
      camera.initialized = true;
    }
    renderTopBar();
    renderAdvisorStack();
    if (selectedCityId) renderCityInspector();
    if (refresh) showToast(`Scanned ${data.empire.totalCities} projects`);
  } catch (err) {
    showToast(`Map load error: ${err.message}`);
  }
}

async function sendAgentResponse(agentId, action, text = '', requestId = '') {
  if (demoMode) {
    for (const c of worldData.cities) {
      for (const a of c.liveAgents || []) {
        if (a.id === agentId) {
          a.status = action === 'deny' ? 'needs_attention' : 'working';
          a.pendingPrompt = null;
          a.currentStep = text ? `Received order: "${text}"` : action === 'deny' ? 'Action denied from Empire Map' : 'Approved — resuming task…';
          c.status = a.status;
        }
      }
    }
    worldData.empire.needsInputCities = worldData.cities.filter((c) => c.status === 'needs_input').length;
    renderTopBar();
    renderAdvisorStack();
    if (selectedCityId) renderCityInspector();
    showToast(text ? 'Order sent (demo)' : `Sent ${action} (demo)`);
    return;
  }

  try {
    const resp = await fetch(`/api/agents/${encodeURIComponent(agentId)}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: text ? 'reply' : action,
        text: text || '',
        requestId: requestId || undefined,
        sourceDevice: 'Empire Map',
      }),
    });
    const res = await resp.json();
    showToast(res.warning || res.message || (text ? 'Order delivered to agent' : `Sent: ${action}`));
    loadProjectMap(false);
  } catch {
    showToast('Failed to send command to Hub');
  }
}

async function savePinnedNextStep(projectId, nextStep) {
  if (demoMode) {
    const c = worldData?.cities.find((x) => x.id === projectId);
    if (c) {
      c.customNextStep = nextStep;
      c.nextMove = nextStep
        ? { priority: 3, category: 'pinned', badge: '🧭 PINNED NEXT', title: nextStep, detail: 'Pinned in demo mode', source: 'Pinned Note' }
        : c.nextMove;
      renderCityInspector();
      showToast(nextStep ? 'Next step pinned (demo)' : 'Cleared next step (demo)');
    }
    return;
  }
  try {
    const resp = await fetch('/api/projects/next-step', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, nextStep }),
    });
    const res = await resp.json();
    if (res.ok) {
      showToast(nextStep ? 'Next step pinned for this project' : 'Marked next step done!');
      await loadProjectMap(false);
    } else {
      showToast(res.error || 'Could not save next step');
    }
  } catch {
    showToast('Could not reach Hub');
  }
}

async function focusProject(cityId) {
  if (demoMode) {
    showToast('Focused project on Mac (demo)');
    return;
  }
  try {
    const resp = await fetch('/api/projects/focus', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: cityId }),
    });
    const res = await resp.json();
    showToast(res.message || (res.ok ? 'Focused on Mac' : res.error || 'Could not focus'));
  } catch {
    showToast('Could not reach Hub');
  }
}

async function focusAgent(agentId) {
  if (demoMode) {
    showToast('Focused agent IDE (demo)');
    return;
  }
  try {
    await fetch(`/api/agents/${encodeURIComponent(agentId)}/focus`, { method: 'POST' });
    showToast('Focused IDE window on Mac');
  } catch {
    showToast('Could not focus IDE');
  }
}

function connectWebSocket() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  const wsPill = $('#ws-pill');
  ws.onopen = () => {
    reconnectMs = 700;
    wsPill.classList.remove('offline');
    wsPill.querySelector('.ws-text').textContent = 'Live';
  };
  ws.onclose = () => {
    wsPill.classList.add('offline');
    wsPill.querySelector('.ws-text').textContent = 'Reconnecting';
    setTimeout(connectWebSocket, reconnectMs);
    reconnectMs = Math.min(reconnectMs * 2, 8000);
  };
  ws.onerror = () => ws.close();
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'state_sync' && !demoMode) {
        // Lightweight re-fetch: git data is cached 15s on server while live agents overlay immediately!
        loadProjectMap(false);
      }
    } catch {}
  };
}

// ==================== INPUT EVENTS (PAN, ZOOM, CLICK, TOUCH, KEYS) ====================
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (activePointers.size === 1) {
    isDragging = true;
    dragMoved = false;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    camStartX = camera.targetX;
    camStartY = camera.targetY;
    canvas.classList.add('dragging');
  } else if (activePointers.size === 2) {
    isDragging = false;
    const pts = Array.from(activePointers.values());
    pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    pinchStartZoom = camera.targetZoom;
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (activePointers.has(e.pointerId)) {
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }

  if (activePointers.size === 2 && pinchStartDist > 0) {
    const pts = Array.from(activePointers.values());
    const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    camera.targetZoom = Math.max(0.42, Math.min(2.3, pinchStartZoom * (dist / pinchStartDist)));
    return;
  }

  if (isDragging) {
    const dx = e.clientX - dragStartX;
    const dy = e.clientY - dragStartY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragMoved = true;
    camera.targetX = camStartX - dx / camera.zoom;
    camera.targetY = camStartY - dy / camera.zoom;
    camera.x = camera.targetX;
    camera.y = camera.targetY;
    tooltipEl.classList.add('hidden');
    return;
  }

  // Hover detection
  const rect = canvas.getBoundingClientRect();
  const hit = hitTest(e.clientX - rect.left, e.clientY - rect.top);
  hoveredTarget = hit;
  canvas.classList.toggle('pointer', Boolean(hit));

  if (hit) {
    if (hit.kind === 'unit') {
      tooltipEl.innerHTML = `
        <div class="tt-title">${esc(hit.unit.agent.name)} · ${esc(hit.city.displayName)}</div>
        <div class="tt-sub">Status: ${esc(hit.unit.agent.status.replace('_', ' '))}</div>
        <div class="tt-body">${esc(cleanPreview(hit.unit.agent.currentTask || hit.unit.agent.currentStep) || 'Stationed unit')}</div>
      `;
    } else {
      const c = hit.city;
      const fogNote = c.visibility === 'fog' ? ' · Fog of War (dormant)' : '';
      tooltipEl.innerHTML = `
        <div class="tt-title">${c.isCapital ? '👑 ' : ''}${esc(c.displayName)}</div>
        <div class="tt-sub">${esc(c.tier)} · Pop ${c.population} · ${esc(c.branch || 'workspace')}${fogNote}</div>
        <div class="tt-body">${esc(cleanPreview(c.summary))}</div>
      `;
    }
    tooltipEl.style.left = `${Math.min(window.innerWidth - 275, e.clientX + 16)}px`;
    tooltipEl.style.top = `${Math.min(window.innerHeight - 110, e.clientY + 14)}px`;
    tooltipEl.classList.remove('hidden');
  } else {
    tooltipEl.classList.add('hidden');
  }
});

canvas.addEventListener('pointerleave', () => {
  tooltipEl.classList.add('hidden');
});

canvas.addEventListener('pointerup', (e) => {
  activePointers.delete(e.pointerId);
  canvas.classList.remove('dragging');
  if (isDragging && !dragMoved) {
    const rect = canvas.getBoundingClientRect();
    const hit = hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (hit && hit.city) {
      openCityInspector(hit.city.id);
      focusCameraOnCity(hit.city);
    } else {
      closeCityInspector();
    }
  }
  isDragging = false;
});

canvas.addEventListener('pointercancel', (e) => {
  activePointers.delete(e.pointerId);
  isDragging = false;
  canvas.classList.remove('dragging');
});

canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    camera.targetZoom = Math.max(0.42, Math.min(2.3, camera.targetZoom * factor));
  },
  { passive: false }
);

// Minimap click/drag navigation
let miniDragging = false;
function panFromMinimap(e) {
  const rect = miniCanvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const pad = 160;
  const minX = cityBounds.minX - pad;
  const maxX = cityBounds.maxX + pad;
  const minY = cityBounds.minY - pad;
  const maxY = cityBounds.maxY + pad;
  const scale = Math.min(miniCanvas.width / Math.max(1, maxX - minX), miniCanvas.height / Math.max(1, maxY - minY));
  const ox = (miniCanvas.width - (maxX - minX) * scale) / 2 - minX * scale;
  const oy = (miniCanvas.height - (maxY - minY) * scale) / 2 - minY * scale;
  camera.targetX = (mx - ox) / scale;
  camera.targetY = (my - oy) / scale;
}
miniCanvas.addEventListener('pointerdown', (e) => {
  miniDragging = true;
  miniCanvas.setPointerCapture(e.pointerId);
  panFromMinimap(e);
});
miniCanvas.addEventListener('pointermove', (e) => {
  if (miniDragging) panFromMinimap(e);
});
miniCanvas.addEventListener('pointerup', () => {
  miniDragging = false;
});

// UI Buttons & Delegated Actions
document.querySelectorAll('.civ-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeFilter = btn.dataset.filter;
    document.querySelectorAll('.civ-tab').forEach((b) => b.classList.toggle('active', b === btn));
  });
});

document.querySelectorAll('[data-quick-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.quickFilter;
    if (mode === 'alerts' && worldData) {
      const target = worldData.cities.find((c) => c.status === 'needs_input' || c.status === 'needs_attention');
      if (target) {
        openCityInspector(target.id);
        focusCameraOnCity(target, 1.25);
        return;
      }
    }
    if (mode === 'working' && worldData) {
      const target = worldData.cities.find((c) => c.liveAgents.length > 0);
      if (target) {
        openCityInspector(target.id);
        focusCameraOnCity(target, 1.2);
        return;
      }
    }
    activeFilter = activeFilter === mode ? 'all' : mode;
    document.querySelectorAll('.civ-tab').forEach((b) => b.classList.toggle('active', b.dataset.filter === activeFilter));
  });
});

$('#map-search').addEventListener('input', (e) => {
  searchQuery = e.target.value;
  const visible = getVisibleCities();
  if (searchQuery.trim() && visible.length === 1) {
    focusCameraOnCity(visible[0], 1.15);
  }
});

$('#btn-toggle-fog').addEventListener('click', () => {
  revealFog = !revealFog;
  renderTopBar();
  showToast(revealFog ? 'Fog of War lifted — all dormant repos revealed' : 'Fog of War restored');
});

$('#btn-next-briefing')?.addEventListener('click', () => {
  renderNextBriefingModal();
  $('#next-modal').classList.remove('hidden');
});

$('#btn-next-move-main')?.addEventListener('click', () => {
  renderNextBriefingModal();
  $('#next-modal').classList.remove('hidden');
});

$('#btn-next-move-cycle')?.addEventListener('click', cycleNextMove);

$('#btn-close-next')?.addEventListener('click', () => {
  $('#next-modal').classList.add('hidden');
});

$('#next-modal')?.addEventListener('click', (e) => {
  if (e.target === $('#next-modal')) {
    $('#next-modal').classList.add('hidden');
    return;
  }
  const row = e.target.closest('[data-briefing-city]');
  if (row && worldData) {
    const city = worldData.cities.find((c) => c.id === row.dataset.briefingCity);
    $('#next-modal').classList.add('hidden');
    if (city) {
      openCityInspector(city.id);
      focusCameraOnCity(city, 1.25);
    }
  }
});

$('#btn-ledger').addEventListener('click', () => {
  renderLedgerModal();
  $('#ledger-modal').classList.remove('hidden');
});

$('#btn-close-ledger').addEventListener('click', () => {
  $('#ledger-modal').classList.add('hidden');
});

$('#ledger-modal').addEventListener('click', (e) => {
  if (e.target === $('#ledger-modal')) $('#ledger-modal').classList.add('hidden');
  const row = e.target.closest('[data-ledger-city]');
  if (row && worldData) {
    const city = worldData.cities.find((c) => c.id === row.dataset.ledgerCity);
    $('#ledger-modal').classList.add('hidden');
    if (city) {
      openCityInspector(city.id);
      focusCameraOnCity(city, 1.2);
    }
  }
});

$('#btn-refresh').addEventListener('click', () => loadProjectMap(true));

$('#btn-demo').addEventListener('click', () => {
  demoMode = !demoMode;
  localStorage.setItem('incontrol.demo', demoMode ? 'on' : 'off');
  selectedCityId = null;
  camera.initialized = false;
  $('#city-inspector').classList.add('hidden');
  loadProjectMap(false);
  showToast(demoMode ? 'Demo Empire activated' : 'Live Empire restored');
});

$('#btn-close-inspector').addEventListener('click', closeCityInspector);
$('#btn-insp-focus').addEventListener('click', () => {
  if (selectedCityId) focusProject(selectedCityId);
});
$('#btn-insp-center').addEventListener('click', () => {
  const city = worldData?.cities.find((c) => c.id === selectedCityId);
  if (city) focusCameraOnCity(city, 1.25);
});

$('#btn-zoom-in').addEventListener('click', () => {
  camera.targetZoom = Math.min(2.3, camera.targetZoom * 1.22);
});
$('#btn-zoom-out').addEventListener('click', () => {
  camera.targetZoom = Math.max(0.42, camera.targetZoom * 0.82);
});
$('#btn-zoom-fit').addEventListener('click', () => fitCameraToEmpire(false));

// Delegated clicks inside Advisor Stack & City Inspector
document.addEventListener('click', (e) => {
  const jumpBtn = e.target.closest('[data-jump-city]');
  if (jumpBtn && worldData) {
    const city = worldData.cities.find((c) => c.id === jumpBtn.dataset.jumpCity);
    if (city) {
      openCityInspector(city.id);
      focusCameraOnCity(city, 1.25);
    }
    return;
  }

  const respBtn = e.target.closest('[data-quick-respond]');
  if (respBtn) {
    sendAgentResponse(respBtn.dataset.quickRespond, respBtn.dataset.action, '', respBtn.dataset.req || '');
    return;
  }

  const focusBtn = e.target.closest('[data-focus-agent]');
  if (focusBtn) {
    focusAgent(focusBtn.dataset.focusAgent);
    return;
  }

  const clearBtn = e.target.closest('[data-clear-next-step]');
  if (clearBtn) {
    savePinnedNextStep(clearBtn.dataset.clearNextStep, '');
  }
});

document.addEventListener('submit', (e) => {
  const pinForm = e.target.closest('[data-pin-next-step]');
  if (pinForm) {
    e.preventDefault();
    const input = pinForm.querySelector('input');
    savePinnedNextStep(pinForm.dataset.pinNextStep, (input?.value || '').trim());
    return;
  }

  const form = e.target.closest('[data-steer-agent]');
  if (!form) return;
  e.preventDefault();
  const input = form.querySelector('.unit-steer-input');
  const text = (input?.value || '').trim();
  if (!text) return;
  input.value = '';
  sendAgentResponse(form.dataset.steerAgent, 'reply', text);
});

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea')) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (e.key === '/') {
    e.preventDefault();
    $('#map-search').focus();
  } else if (e.key === 'Escape') {
    $('#ledger-modal').classList.add('hidden');
    $('#next-modal').classList.add('hidden');
    closeCityInspector();
  } else if (e.key === 'n' || e.key === 'N') {
    cycleNextMove();
  } else if (e.key === 'f' || e.key === 'F') {
    fitCameraToEmpire(false);
  } else if (e.key === 'r' || e.key === 'R') {
    loadProjectMap(true);
  } else if (e.key === ' ') {
    e.preventDefault();
    const target = worldData?.cities.find((c) => c.status === 'needs_input' || c.status === 'needs_attention');
    if (target) {
      openCityInspector(target.id);
      focusCameraOnCity(target, 1.25);
    }
  } else if (e.key === '+' || e.key === '=') {
    camera.targetZoom = Math.min(2.3, camera.targetZoom * 1.18);
  } else if (e.key === '-') {
    camera.targetZoom = Math.max(0.42, camera.targetZoom * 0.85);
  }
});

// ==================== BOOT & RENDER LOOP ====================
function animate(time) {
  drawMainWorld(time);
  requestAnimationFrame(animate);
}

syncTopbarHeight();
if (typeof ResizeObserver !== 'undefined') {
  const topbarEl = document.querySelector('.civ-topbar');
  if (topbarEl) new ResizeObserver(syncTopbarHeight).observe(topbarEl);
}
window.addEventListener('resize', syncTopbarHeight);
loadProjectMap(false);
connectWebSocket();
requestAnimationFrame(animate);
