import './style.css';
import { SoundEngine } from './audio/sfx.ts';
import { StarfallParryGame } from './parry/parryGame.ts';
import { TheaterRenderer } from './render/renderer.ts';
import { TheaterSimulation } from './sim/simulation.ts';
import type { CommandMode } from './sim/types.ts';
import { TheaterHud } from './ui/hud.ts';

const viewportEl = document.getElementById('viewport');
const hudEl = document.getElementById('hud');

if (!viewportEl || !hudEl) {
  throw new Error('Missing #viewport or #hud container');
}

const sfx = new SoundEngine();

type AppMode = 'parry' | 'theater';
let currentMode: AppMode =
  new URLSearchParams(window.location.search).get('mode') === 'theater' ? 'theater' : 'parry';

// --- THEATER // 09 controller ---
let theaterActive = false;
let theaterAnimId = 0;
let theaterRenderer: TheaterRenderer | null = null;
let theaterHud: TheaterHud | null = null;
let theaterSim: TheaterSimulation | null = null;
let activeCommand: CommandMode = 'orbitalStrike';
let lastTime = performance.now();
let hudAccum = 0;
let frames = 0;
let fpsAccum = 0;
let currentFps = 60;

function onTheaterKeyDown(e: KeyboardEvent): void {
  if (!theaterActive || !theaterRenderer || !theaterHud || !theaterSim) return;
  if (e.key === '1') {
    activeCommand = 'rally';
    theaterRenderer.activeCommand = 'rally';
    theaterHud.setActiveCommand('rally');
  } else if (e.key === '2') {
    activeCommand = 'dropPod';
    theaterRenderer.activeCommand = 'dropPod';
    theaterHud.setActiveCommand('dropPod');
  } else if (e.key === '3') {
    activeCommand = 'orbitalStrike';
    theaterRenderer.activeCommand = 'orbitalStrike';
    theaterHud.setActiveCommand('orbitalStrike');
  } else if (e.key === '4') {
    activeCommand = 'empBarrage';
    theaterRenderer.activeCommand = 'empBarrage';
    theaterHud.setActiveCommand('empBarrage');
  } else if (e.code === 'Space') {
    e.preventDefault();
    theaterSim.paused = !theaterSim.paused;
  } else if (e.key.toLowerCase() === 'h') {
    theaterRenderer.overlays.heatmap = !theaterRenderer.overlays.heatmap;
    theaterHud.toggleOverlayVisual('heatmap');
  } else if (e.key.toLowerCase() === 'v') {
    theaterRenderer.overlays.intentVectors = !theaterRenderer.overlays.intentVectors;
    theaterHud.toggleOverlayVisual('intentVectors');
  } else if (e.key.toLowerCase() === 'r') {
    theaterSim.reset();
  }
}

function theaterLoop(now: number): void {
  if (!theaterActive || !theaterSim || !theaterRenderer || !theaterHud) return;
  theaterAnimId = requestAnimationFrame(theaterLoop);
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  frames++;
  fpsAccum += dt;
  if (fpsAccum >= 0.5) {
    currentFps = Math.round(frames / fpsAccum);
    frames = 0;
    fpsAccum = 0;
  }

  theaterSim.step(dt);
  theaterRenderer.sync(theaterSim, now * 0.001);

  hudAccum += dt;
  if (hudAccum >= 0.1) {
    hudAccum = 0;
    theaterHud.update(theaterSim.getTelemetry(currentFps));
  }
}

function mountTheater(): void {
  if (theaterActive) return;
  parryGame.unmount();
  theaterActive = true;
  currentMode = 'theater';
  document.title = 'THEATER // 09 — 3D Tactical War-AI Sandbox';
  viewportEl!.innerHTML = '';
  hudEl!.innerHTML = '';

  theaterSim = new TheaterSimulation({
    onOrbitalCharge: () => sfx.playOrbitalCharge(),
    onExplosion: (intensity) => sfx.playExplosion(intensity),
    onEmp: () => sfx.playEmp(),
    onDropPod: () => sfx.playDropPod(),
    onCameraShake: (amount) => theaterRenderer?.addCameraShake(amount),
  });

  activeCommand = 'orbitalStrike';

  theaterRenderer = new TheaterRenderer(viewportEl!, (x, z) => {
    if (theaterSim?.issuePlayerCommand(activeCommand, x, z)) {
      sfx.playClick();
    }
  });

  theaterHud = new TheaterHud(hudEl!, {
    onSelectCommand: (mode) => {
      activeCommand = mode;
      if (theaterRenderer) theaterRenderer.activeCommand = mode;
      sfx.playClick();
    },
    onTogglePause: () => {
      if (theaterSim) theaterSim.paused = !theaterSim.paused;
      sfx.playClick();
    },
    onSetSpeed: (speed) => {
      if (theaterSim) {
        theaterSim.speed = speed;
        theaterSim.paused = false;
      }
      sfx.playClick();
    },
    onSetCamera: (preset) => {
      theaterRenderer?.setCameraPreset(preset);
      sfx.playClick();
    },
    onToggleOverlay: (key) => {
      if (theaterRenderer) {
        theaterRenderer.overlays[key] = !theaterRenderer.overlays[key];
      }
      sfx.playClick();
    },
    onToggleAudio: () => sfx.toggle(),
    onReset: () => {
      theaterSim?.reset();
      sfx.playClick();
    },
    onSwitchToParry: () => {
      sfx.playClick();
      switchMode('parry');
    },
  });

  window.addEventListener('keydown', onTheaterKeyDown);
  lastTime = performance.now();
  hudAccum = 0;
  theaterHud.update(theaterSim.getTelemetry(60));
  theaterAnimId = requestAnimationFrame(theaterLoop);
}

function unmountTheater(): void {
  if (!theaterActive) return;
  theaterActive = false;
  cancelAnimationFrame(theaterAnimId);
  window.removeEventListener('keydown', onTheaterKeyDown);
  if (theaterRenderer) {
    window.removeEventListener('resize', theaterRenderer.handleResize);
    theaterRenderer = null;
  }
  theaterHud = null;
  theaterSim = null;
}

const parryGame = new StarfallParryGame(viewportEl, hudEl, sfx, () => {
  switchMode('theater');
});

function switchMode(mode: AppMode): void {
  const url = new URL(window.location.href);
  url.searchParams.set('mode', mode);
  window.history.replaceState({}, '', url.toString());

  if (mode === 'parry') {
    unmountTheater();
    currentMode = 'parry';
    document.title = 'STARFALL // PARRY — 3D Action-Parry Arena';
    parryGame.mount();
  } else {
    mountTheater();
  }
}

if (currentMode === 'theater') {
  mountTheater();
} else {
  document.title = 'STARFALL // PARRY — 3D Action-Parry Arena';
  parryGame.mount();
}
