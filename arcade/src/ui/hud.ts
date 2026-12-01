import type { CameraPreset, OverlayFlags } from '../render/renderer.ts';
import type { CommandMode, SimTelemetry } from '../sim/types.ts';

export interface HudCallbacks {
  onSelectCommand: (mode: CommandMode) => void;
  onTogglePause: () => void;
  onSetSpeed: (speed: number) => void;
  onSetCamera: (preset: CameraPreset) => void;
  onToggleOverlay: (key: keyof OverlayFlags) => void;
  onToggleAudio: () => boolean;
  onReset: () => void;
  onSwitchToParry: () => void;
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export class TheaterHud {
  private root: HTMLElement;
  private cb: HudCallbacks;
  private inspectorCollapsed = false;
  private activeCommand: CommandMode = 'orbitalStrike';
  private activeCamera: CameraPreset = 'tactical';
  private overlays: OverlayFlags = { heatmap: true, intentVectors: true, sectors: true };

  // Cached DOM refs for fast 10Hz telemetry updates without full DOM rebuilds
  private elTimer!: HTMLElement;
  private elFps!: HTMLElement;
  private elVanUnits!: HTMLElement;
  private elDomUnits!: HTMLElement;
  private elVanHqBar!: HTMLElement;
  private elDomHqBar!: HTMLElement;
  private elForceVan!: HTMLElement;
  private elForceDom!: HTMLElement;
  private elCasualties!: HTMLElement;
  private elPauseBtn!: HTMLButtonElement;
  private elSpeed1Btn!: HTMLButtonElement;
  private elSpeed2Btn!: HTMLButtonElement;

  private elPosture!: HTMLElement;
  private elThreatVal!: HTMLElement;
  private elThreatBar!: HTMLElement;
  private elEcoBar!: HTMLElement;
  private elMilBar!: HTMLElement;
  private elEcoPct!: HTMLElement;
  private elMilPct!: HTMLElement;
  private elAtkCount!: HTMLElement;
  private elDefCount!: HTMLElement;
  private elResCount!: HTMLElement;
  private elDomRes!: HTMLElement;
  private elLogList!: HTMLElement;
  private elVictory!: HTMLElement;
  private elVictoryTitle!: HTMLElement;
  private elVictorySub!: HTMLElement;

  private cmdButtons = new Map<CommandMode, { btn: HTMLButtonElement; cd: HTMLElement }>();

  constructor(root: HTMLElement, cb: HudCallbacks) {
    this.root = root;
    this.cb = cb;
    this.renderShell();
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <header class="top-bar">
        <div class="brand-block">
          <div class="brand-mark">09</div>
          <div>
            <div class="brand-title">THEATER // 09</div>
            <div class="brand-sub">3D WAR-AI SANDBOX · CLICK TERRAIN TO INTERVENE</div>
          </div>
        </div>

        <div class="battle-balance">
          <div class="faction-readout van">
            <span class="label">VANGUARD</span>
            <span class="val" id="van-units">0</span>
            <div class="hq-track"><div class="hq-fill van" id="van-hq-bar"></div></div>
          </div>
          <div class="balance-center">
            <div class="clock-row">
              <span id="sim-clock">00:00</span>
              <span class="sep">·</span>
              <span id="sim-casualties">0 KIA</span>
              <span class="sep">·</span>
              <span id="sim-fps">60 FPS</span>
            </div>
            <div class="force-track">
              <div class="force-van" id="force-van"></div>
              <div class="force-dom" id="force-dom"></div>
            </div>
          </div>
          <div class="faction-readout dom">
            <span class="label">DOMINION AI</span>
            <span class="val" id="dom-units">0</span>
            <div class="hq-track"><div class="hq-fill dom" id="dom-hq-bar"></div></div>
          </div>
        </div>

        <div class="top-controls">
          <div class="btn-group">
            <button class="icon-btn" id="btn-pause" title="Pause / Resume (Space)">||</button>
            <button class="icon-btn active" id="btn-speed-1" title="Normal speed">1×</button>
            <button class="icon-btn" id="btn-speed-2" title="Double speed">2×</button>
          </div>
          <div class="btn-group cam-group">
            <button class="icon-btn active" data-cam="tactical">TAC</button>
            <button class="icon-btn" data-cam="lowOrbit">LOW</button>
            <button class="icon-btn" data-cam="overview">TOP</button>
          </div>
          <button class="icon-btn" id="btn-audio" title="Toggle procedural SFX">SFX OFF</button>
          <button class="icon-btn accent" id="btn-reset" title="Reset simulation (R)">RESET</button>
          <a class="icon-btn" href="../Project10.html" title="Back to the Iron Remnant project">PROJECT</a>
          <button class="icon-btn active" id="btn-switch-parry" title="Play STARFALL // PARRY arcade">PLAY PARRY</button>
        </div>
      </header>

      <aside class="ai-inspector" id="ai-inspector">
        <div class="panel-header">
          <div class="panel-title-wrap">
            <span class="pulse-dot"></span>
            <span class="panel-title">DOMINION WAR-AI BRAIN</span>
          </div>
          <button class="collapse-btn" id="btn-collapse-ai" title="Toggle Inspector">−</button>
        </div>

        <div class="inspector-body" id="inspector-body">
          <div class="posture-row">
            <span class="meta-label">POSTURE</span>
            <span class="posture-badge" id="ai-posture">EXPANDING</span>
          </div>

          <div class="metric-block">
            <div class="metric-head">
              <span class="meta-label">THREAT INDEX</span>
              <span class="mono-val" id="ai-threat-val">18 / 100</span>
            </div>
            <div class="meter-track"><div class="meter-fill threat" id="ai-threat-bar"></div></div>
          </div>

          <div class="metric-block">
            <div class="metric-head">
              <span class="meta-label">ECO vs. MIL ALLOCATION</span>
              <span class="mono-val"><span id="ai-eco-pct">45%</span> / <span id="ai-mil-pct">55%</span></span>
            </div>
            <div class="split-track">
              <div class="split-eco" id="ai-eco-bar"></div>
              <div class="split-mil" id="ai-mil-bar"></div>
            </div>
          </div>

          <div class="squad-grid">
            <div class="squad-pill">
              <span class="dot atk"></span>
              <span class="sq-name">ATTACK</span>
              <span class="sq-num" id="ai-atk">0</span>
            </div>
            <div class="squad-pill">
              <span class="dot def"></span>
              <span class="sq-name">DEFENSE</span>
              <span class="sq-num" id="ai-def">0</span>
            </div>
            <div class="squad-pill">
              <span class="dot res"></span>
              <span class="sq-name">RESERVE</span>
              <span class="sq-num" id="ai-res">0</span>
            </div>
          </div>

          <div class="econ-row">
            <span class="meta-label">AI TREASURY</span>
            <span class="mono-val" id="ai-dom-res">160 (+18/s)</span>
          </div>

          <div class="log-section">
            <div class="meta-label">LIVE DECISION FEED</div>
            <div class="log-list" id="ai-log-list"></div>
          </div>
        </div>
      </aside>

      <footer class="command-dock">
        <div class="dock-section abilities">
          <button class="cmd-btn" data-cmd="rally">
            <span class="hotkey">1</span>
            <span class="cmd-name">RALLY SQUADS</span>
            <span class="cmd-desc">Direct Vanguard</span>
            <span class="cmd-cd" data-cd="rally"></span>
          </button>
          <button class="cmd-btn" data-cmd="dropPod">
            <span class="hotkey">2</span>
            <span class="cmd-name">DROP POD</span>
            <span class="cmd-desc">+8 Troopers & Mechs</span>
            <span class="cmd-cd" data-cd="dropPod"></span>
          </button>
          <button class="cmd-btn active orange" data-cmd="orbitalStrike">
            <span class="hotkey">3</span>
            <span class="cmd-name">ORBITAL STRIKE</span>
            <span class="cmd-desc">Heavy Plasma Beam</span>
            <span class="cmd-cd" data-cd="orbitalStrike"></span>
          </button>
          <button class="cmd-btn cyan" data-cmd="empBarrage">
            <span class="hotkey">4</span>
            <span class="cmd-name">EMP BARRAGE</span>
            <span class="cmd-desc">Stun Turrets & AI</span>
            <span class="cmd-cd" data-cd="empBarrage"></span>
          </button>
        </div>

        <div class="dock-divider"></div>

        <div class="dock-section overlays">
          <button class="toggle-chip active" data-overlay="heatmap">HEATMAP</button>
          <button class="toggle-chip active" data-overlay="intentVectors">AI VECTORS</button>
          <button class="toggle-chip active" data-overlay="sectors">SECTORS</button>
        </div>
      </footer>

      <div class="victory-banner hidden" id="victory-banner">
        <div class="victory-card">
          <div class="victory-kicker">THEATER // 09 CONCLUDED</div>
          <h2 id="victory-title">VANGUARD VICTORY</h2>
          <p id="victory-sub">Dominion HQ neutralized.</p>
          <button class="victory-btn" id="btn-victory-reset">LAUNCH NEW SIMULATION</button>
        </div>
      </div>
    `;

    this.elTimer = this.root.querySelector('#sim-clock')!;
    this.elFps = this.root.querySelector('#sim-fps')!;
    this.elCasualties = this.root.querySelector('#sim-casualties')!;
    this.elVanUnits = this.root.querySelector('#van-units')!;
    this.elDomUnits = this.root.querySelector('#dom-units')!;
    this.elVanHqBar = this.root.querySelector('#van-hq-bar')!;
    this.elDomHqBar = this.root.querySelector('#dom-hq-bar')!;
    this.elForceVan = this.root.querySelector('#force-van')!;
    this.elForceDom = this.root.querySelector('#force-dom')!;

    this.elPauseBtn = this.root.querySelector('#btn-pause')!;
    this.elSpeed1Btn = this.root.querySelector('#btn-speed-1')!;
    this.elSpeed2Btn = this.root.querySelector('#btn-speed-2')!;

    this.elPosture = this.root.querySelector('#ai-posture')!;
    this.elThreatVal = this.root.querySelector('#ai-threat-val')!;
    this.elThreatBar = this.root.querySelector('#ai-threat-bar')!;
    this.elEcoBar = this.root.querySelector('#ai-eco-bar')!;
    this.elMilBar = this.root.querySelector('#ai-mil-bar')!;
    this.elEcoPct = this.root.querySelector('#ai-eco-pct')!;
    this.elMilPct = this.root.querySelector('#ai-mil-pct')!;
    this.elAtkCount = this.root.querySelector('#ai-atk')!;
    this.elDefCount = this.root.querySelector('#ai-def')!;
    this.elResCount = this.root.querySelector('#ai-res')!;
    this.elDomRes = this.root.querySelector('#ai-dom-res')!;
    this.elLogList = this.root.querySelector('#ai-log-list')!;

    this.elVictory = this.root.querySelector('#victory-banner')!;
    this.elVictoryTitle = this.root.querySelector('#victory-title')!;
    this.elVictorySub = this.root.querySelector('#victory-sub')!;

    // Wire buttons
    this.elPauseBtn.addEventListener('click', () => this.cb.onTogglePause());
    this.elSpeed1Btn.addEventListener('click', () => this.cb.onSetSpeed(1));
    this.elSpeed2Btn.addEventListener('click', () => this.cb.onSetSpeed(2));

    const audioBtn = this.root.querySelector<HTMLButtonElement>('#btn-audio')!;
    audioBtn.addEventListener('click', () => {
      const on = this.cb.onToggleAudio();
      audioBtn.textContent = on ? 'SFX ON' : 'SFX OFF';
      audioBtn.classList.toggle('active', on);
    });

    this.root.querySelector('#btn-reset')!.addEventListener('click', () => this.cb.onReset());
    this.root.querySelector('#btn-victory-reset')!.addEventListener('click', () => this.cb.onReset());
    this.root.querySelector('#btn-switch-parry')!.addEventListener('click', () => this.cb.onSwitchToParry());

    const collapseBtn = this.root.querySelector<HTMLButtonElement>('#btn-collapse-ai')!;
    const inspectorBody = this.root.querySelector<HTMLElement>('#inspector-body')!;
    collapseBtn.addEventListener('click', () => {
      this.inspectorCollapsed = !this.inspectorCollapsed;
      inspectorBody.classList.toggle('collapsed', this.inspectorCollapsed);
      collapseBtn.textContent = this.inspectorCollapsed ? '+' : '−';
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.cam as CameraPreset;
        this.setActiveCamera(preset);
        this.cb.onSetCamera(preset);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((btn) => {
      const mode = btn.dataset.cmd as CommandMode;
      const cd = btn.querySelector<HTMLElement>(`[data-cd="${mode}"]`)!;
      this.cmdButtons.set(mode, { btn, cd });
      btn.addEventListener('click', () => {
        this.setActiveCommand(mode);
        this.cb.onSelectCommand(mode);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-overlay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.overlay as keyof OverlayFlags;
        this.overlays[key] = !this.overlays[key];
        btn.classList.toggle('active', this.overlays[key]);
        this.cb.onToggleOverlay(key);
      });
    });
  }

  public setActiveCommand(mode: CommandMode): void {
    this.activeCommand = mode;
    for (const [key, entry] of this.cmdButtons.entries()) {
      entry.btn.classList.toggle('active', key === this.activeCommand);
    }
  }

  public setActiveCamera(preset: CameraPreset): void {
    this.activeCamera = preset;
    this.root.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.cam === this.activeCamera);
    });
  }

  public toggleOverlayVisual(key: keyof OverlayFlags): void {
    this.overlays[key] = !this.overlays[key];
    const btn = this.root.querySelector<HTMLButtonElement>(`[data-overlay="${key}"]`);
    if (btn) btn.classList.toggle('active', this.overlays[key]);
  }

  public update(t: SimTelemetry): void {
    this.elTimer.textContent = formatTime(t.elapsed);
    this.elFps.textContent = `${t.fps} FPS`;
    this.elCasualties.textContent = `${t.totalCasualties} KIA`;

    this.elVanUnits.textContent = String(t.vanguardUnits);
    this.elDomUnits.textContent = String(t.dominionUnits);

    this.elVanHqBar.style.width = `${Math.max(0, (t.vanguardHqHp / t.vanguardHqMaxHp) * 100)}%`;
    this.elDomHqBar.style.width = `${Math.max(0, (t.dominionHqHp / t.dominionHqMaxHp) * 100)}%`;

    const total = Math.max(1, t.vanguardUnits + t.dominionUnits);
    const vanPct = (t.vanguardUnits / total) * 100;
    this.elForceVan.style.width = `${vanPct}%`;
    this.elForceDom.style.width = `${100 - vanPct}%`;

    this.elPauseBtn.textContent = t.paused ? '▶' : '||';
    this.elPauseBtn.classList.toggle('active', t.paused);
    this.elSpeed1Btn.classList.toggle('active', t.speed === 1);
    this.elSpeed2Btn.classList.toggle('active', t.speed === 2);

    // AI Inspector
    const ai = t.dominionAI;
    this.elPosture.textContent = ai.posture;
    this.elPosture.dataset.posture = ai.posture;

    this.elThreatVal.textContent = `${ai.threatIndex} / 100`;
    this.elThreatBar.style.width = `${ai.threatIndex}%`;

    const ecoPct = Math.round(ai.economyRatio * 100);
    const milPct = 100 - ecoPct;
    this.elEcoPct.textContent = `${ecoPct}%`;
    this.elMilPct.textContent = `${milPct}%`;
    this.elEcoBar.style.width = `${ecoPct}%`;
    this.elMilBar.style.width = `${milPct}%`;

    this.elAtkCount.textContent = String(ai.attackCount);
    this.elDefCount.textContent = String(ai.defenseCount);
    this.elResCount.textContent = String(ai.reserveCount);
    this.elDomRes.textContent = `${ai.resources} (+${ai.incomePerSec}/s)`;

    // Logs
    this.elLogList.innerHTML = ai.logs
      .slice(0, 6)
      .map(
        (entry) => `
          <div class="log-item ${entry.severity}">
            <span class="log-time">${formatTime(entry.time)}</span>
            <span class="log-msg">${entry.message}</span>
          </div>
        `
      )
      .join('');

    // Cooldowns
    for (const [mode, entry] of this.cmdButtons.entries()) {
      const ab = t.abilities[mode];
      if (ab.cooldown > 0.05) {
        entry.btn.classList.add('cooling');
        entry.cd.textContent = `${ab.cooldown.toFixed(1)}s`;
      } else {
        entry.btn.classList.remove('cooling');
        entry.cd.textContent = '';
      }
    }

    // Victory banner
    if (t.winner) {
      this.elVictory.classList.remove('hidden');
      this.elVictoryTitle.textContent = t.winner === 'vanguard' ? 'VANGUARD VICTORY' : 'DOMINION AI VICTORY';
      this.elVictoryTitle.className = t.winner;
      this.elVictorySub.textContent =
        t.winner === 'vanguard'
          ? `Dominion HQ neutralized in ${formatTime(t.elapsed)} (${t.totalCasualties} total casualties).`
          : `Dominion War-AI overwhelmed Vanguard HQ in ${formatTime(t.elapsed)}.`;
    } else {
      this.elVictory.classList.add('hidden');
    }
  }
}
