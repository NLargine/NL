# Three.js Portfolio Arcade — `STARFALL // PARRY` & `THEATER // 09`

Two interactive 3D Three.js web experiences built with **TypeScript**, instanced rendering, `UnrealBloomPass` post-processing, and procedural Web Audio SFX—designed to embed directly on a GitHub Pages portfolio.

## Included Experiences

### 1. `STARFALL // PARRY` (`?mode=parry`, default)
A fast, zero-tutorial 3D action-parry arena inspired by *Starfall Legacy*'s parry/counter combat loop:
- **Controls:** `WASD` / Arrows to move · `Left-Click` or `Space` to **Parry** · `Shift` or `Right-Click` to **Blink Dash**.
- **Readability:** Reflect glowing **cyan** projectiles and enemy lunges back at 2.8× speed with hit-stop freeze frames, combo multipliers, and instant parry-chain resets; blink-dash through unparryable **red** laser beams.
- **Escalating waves** with Orb Casters, Strikers, Laser Prisms, and a Starfall Sentinel mini-boss every 3 waves.

### 2. `THEATER // 09` (`?mode=theater`)
A live 3D tactical RTS & autonomous War-AI sandbox inspired by *Iron Remnant*:
- **Dominion War-AI (`src/sim/warAI.ts`):** Evaluates sector threat vs. opportunity, shifts postures (`EXPANDING`, `FORTIFYING`, `COUNTER-ATTACK`, `ALL-OUT ASSAULT`, `RECOVERY`), balances economy vs. military spend, rebuilds structures, and splits squads into Attack / Defense / Reserve roles.
- **Overlays & Intervention:** Toggleable 3D **Threat Heatmap (`H`)**, **AI Intent Vectors (`V`)**, **Sectors**, plus **Rally (`1`)**, **Drop Pod (`2`)**, **Orbital Strike (`3`)**, and **EMP Barrage (`4`)**.

## Running Locally

```bash
npm install
npm run dev
```

Serves on `http://127.0.0.1:4190` (use `?mode=parry` or `?mode=theater` to deep-link directly to either experience, or click the switcher button in the top bar).

## Building for Static Deployment (GitHub Pages)

```bash
npm run build
```

Outputs a self-contained static bundle in `../play/` with relative asset paths (`base: './'`), which is what the portfolio serves.
