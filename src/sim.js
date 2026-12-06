import * as THREE from 'three';

export const GRID = 256;
export const WORLD_RADIUS = 44;
const SIZE = WORLD_RADIUS * 2;
const CELL = SIZE / GRID;
const MAX_AGENTS = 12000;
const TAU = Math.PI * 2;
const DGRID = 80;                  // coarse grid used for contact inhibition
const DCELL = SIZE / DGRID;

const EAT_RATE = 0.2;        // nutrient units per second
const MAX_ENERGY = 1.08;     // eating stops here, above DIVIDE_AT on purpose
const DIVIDE_AT = 1.0;
const START_ENERGY = 0.5;
const METABOLISM = 0.018;    // energy per second
const SPEED = 1.35;          // world units per second
const DIVISION_COST = 0.14;

const NUTRIENT_DIFFUSION = 0.3;
const ANTIBIOTIC_DIFFUSION = 1.3;
const ANTIBIOTIC_DECAY = 0.012;
const KILL_THRESHOLD = 0.08;
const KILL_RATE = 7.0;

const PRESETS = {
  colony: { label: 'Колония' },
  competition: { label: 'Конкуренция' },
  lawn: { label: 'Антибиотик' },
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class PetriSim {
  constructor() {
    this.preset = 'colony';
    this.time = 0;
    this.count = 0;

    // Agent state (structure of arrays, swap-remove keeps it compact)
    this.ax = new Float32Array(MAX_AGENTS);
    this.ay = new Float32Array(MAX_AGENTS);
    this.aa = new Float32Array(MAX_AGENTS);
    this.ae = new Float32Array(MAX_AGENTS);
    this.at = new Float32Array(MAX_AGENTS);
    this.as = new Uint8Array(MAX_AGENTS);

    // Fields
    const cells = GRID * GRID;
    this.nutrient = new Float32Array(cells);
    this.nutrientTmp = new Float32Array(cells);
    this.antibiotic = new Float32Array(cells);
    this.antibioticTmp = new Float32Array(cells);
    this.mask = new Uint8Array(cells);
    this.density = new Uint8Array(DGRID * DGRID);
    this.disks = [];

    this.maskCount = 0;
    for (let gy = 0; gy < GRID; gy++) {
      for (let gx = 0; gx < GRID; gx++) {
        const x = -WORLD_RADIUS + (gx + 0.5) * CELL;
        const y = -WORLD_RADIUS + (gy + 0.5) * CELL;
        if (x * x + y * y <= WORLD_RADIUS * WORLD_RADIUS) {
          this.mask[gy * GRID + gx] = 1;
          this.maskCount++;
        }
      }
    }

    // Packed texture: R = nutrient, G = antibiotic
    this.fieldData = new Uint8Array(cells * 4);
    for (let i = 0; i < cells; i++) this.fieldData[i * 4 + 3] = 255;
    this.fieldTexture = new THREE.DataTexture(
      this.fieldData, GRID, GRID, THREE.RGBAFormat, THREE.UnsignedByteType,
    );
    this.fieldTexture.minFilter = THREE.LinearFilter;
    this.fieldTexture.magFilter = THREE.LinearFilter;
    this.fieldTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.fieldTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.fieldTexture.flipY = false;
    this.fieldTexture.colorSpace = THREE.NoColorSpace;
    this.fieldTexture.needsUpdate = true;

    this.reset('colony');
  }

  reset(preset = this.preset) {
    this.preset = preset;
    this.time = 0;
    this.count = 0;
    this.disks.length = 0;

    this.nutrient.fill(0);
    this.antibiotic.fill(0);
    for (let i = 0; i < this.mask.length; i++) {
      if (this.mask[i]) this.nutrient[i] = 1.0;
    }

    if (preset === 'competition') {
      this.seedColony(-21, 0, 52, 1.3, 0, 0.5);
      this.seedColony(21, 0, 52, 1.3, 1, 0.5);
    } else if (preset === 'lawn') {
      this.seedLawn(700);
      this.addDisk(0, 0);
    } else {
      this.seedColony(0, 0, 56, 1.4, 0, 0.5);
    }

    this.syncTexture();
  }

  seedColony(cx, cy, count, radius, strain, energy) {
    for (let k = 0; k < count && this.count < MAX_AGENTS; k++) {
      const r = Math.sqrt(Math.random()) * radius;
      const a = Math.random() * TAU;
      this.spawn(cx + Math.cos(a) * r, cy + Math.sin(a) * r, Math.random() * TAU, strain,
        energy + Math.random() * 0.12);
    }
  }

  seedLawn(count) {
    for (let k = 0; k < count && this.count < MAX_AGENTS; k++) {
      const r = Math.sqrt(Math.random()) * (WORLD_RADIUS - 2.5);
      const a = Math.random() * TAU;
      this.spawn(Math.cos(a) * r, Math.sin(a) * r, Math.random() * TAU,
        0, 0.3 + Math.random() * 0.12);
    }
  }

  spawn(x, y, angle, strain, energy) {
    if (this.count >= MAX_AGENTS) return;
    const i = this.count++;
    this.ax[i] = x;
    this.ay[i] = y;
    this.aa[i] = angle;
    this.ae[i] = energy;
    this.at[i] = Math.random() * 0.3;
    this.as[i] = strain;
  }

  /** Inoculate a small droplet at a world position (left click). */
  inoculate(x, y, strain = 0, count = 22) {
    if (x * x + y * y > (WORLD_RADIUS - 2) ** 2) return;
    this.seedColony(x, y, count, 0.9, strain, 0.42);
  }

  /** Drop an antibiotic disk; the field diffuses out and kills susceptible cells. */
  addDisk(x, y) {
    if (x * x + y * y > (WORLD_RADIUS - 3) ** 2) return;
    const disk = { x, y, r: 3.1, life: 65, maxLife: 65 };
    this.disks.push(disk);
    if (this.disks.length > 7) this.disks.shift();
    // Show the antibiotic immediately, even while the simulation is paused.
    this.stampDisk(disk, 1);
    this.syncTexture();
  }

  step(dt) {
    this.time += dt;

    this.diffuse(dt);
    this.updateDisks(dt);

    this.density.fill(0);
    const density = this.density;
    for (let i = 0; i < this.count; i++) {
      const dx = clamp(((this.ax[i] + WORLD_RADIUS) / DCELL) | 0, 0, DGRID - 1);
      const dy = clamp(((this.ay[i] + WORLD_RADIUS) / DCELL) | 0, 0, DGRID - 1);
      const di = dy * DGRID + dx;
      if (density[di] < 255) density[di]++;
    }

    const n = this.nutrient;
    const ab = this.antibiotic;
    let i = 0;
    while (i < this.count) {
      let x = this.ax[i], y = this.ay[i];
      let angle = this.aa[i], energy = this.ae[i];

      const gx = clamp(((x + WORLD_RADIUS) / CELL) | 0, 0, GRID - 1);
      const gy = clamp(((y + WORLD_RADIUS) / CELL) | 0, 0, GRID - 1);
      const ci = gy * GRID + gx;

      // Feed: only cells with appetite eat, so the colony interior goes dormant
      // while the rim keeps expanding into fresh agar.
      const appetite = MAX_ENERGY - energy;
      if (appetite > 0.001 && n[ci] > 0) {
        const take = Math.min(n[ci], EAT_RATE * dt, appetite);
        n[ci] -= take;
        energy += take;
      }
      energy -= METABOLISM * dt;

      // Antibiotic killing
      const drug = ab[ci];
      if (drug > KILL_THRESHOLD) {
        energy -= (drug - KILL_THRESHOLD) * KILL_RATE * dt;
      }
      if (energy <= 0) {
        energy = 0;
        if (drug > KILL_THRESHOLD * 0.75) {
          this.kill(i);
          continue;
        }
      }

      // Run-and-tumble with a chemotactic bias up the nutrient gradient
      let timer = this.at[i] - dt;
      if (timer <= 0) {
        const nx1 = n[gy * GRID + Math.min(gx + 1, GRID - 1)];
        const nx0 = n[gy * GRID + Math.max(gx - 1, 0)];
        const ny1 = n[Math.min(gy + 1, GRID - 1) * GRID + gx];
        const ny0 = n[Math.max(gy - 1, 0) * GRID + gx];
        const gradX = nx1 - nx0;
        const gradY = ny1 - ny0;
        const grad = Math.hypot(gradX, gradY);
        const bias = clamp(grad * 9, 0, 0.92);
        if (grad > 0.004) {
          const target = Math.atan2(gradY, gradX);
          angle = target + (Math.random() - 0.5) * (TAU * (1 - bias) + 0.5 * bias);
        } else {
          angle = Math.random() * TAU;
        }
        timer = 0.09 + Math.random() * 0.33;
      }
      angle += (Math.random() - 0.5) * 0.7 * dt;

      const speed = SPEED * (0.65 + 0.55 * Math.min(energy, 1));
      x += Math.cos(angle) * speed * dt;
      y += Math.sin(angle) * speed * dt;

      // Keep cells inside the agar disc
      const rr = Math.hypot(x, y);
      const rim = WORLD_RADIUS - 1.4;
      if (rr > rim) {
        const s = rim / rr;
        x *= s;
        y *= s;
        angle = Math.atan2(-y, -x) + (Math.random() - 0.5) * 1.4;
      }

      // Binary fission, limited by crowding and available nutrient
      if (energy >= DIVIDE_AT && this.count < MAX_AGENTS && drug < KILL_THRESHOLD) {
        const ndx = clamp(((x + WORLD_RADIUS) / DCELL) | 0, 0, DGRID - 1);
        const ndy = clamp(((y + WORLD_RADIUS) / DCELL) | 0, 0, DGRID - 1);
        // Exclude the divider itself: only divide if the coarse cell is otherwise free.
        if (density[ndy * DGRID + ndx] <= 1) {
          const off = 0.65;
          const side = Math.random() < 0.5 ? 1 : -1;
          const nx = x + Math.cos(angle + Math.PI * 0.5 * side) * off;
          const ny = y + Math.sin(angle + Math.PI * 0.5 * side) * off;
          const ddx = clamp(((nx + WORLD_RADIUS) / DCELL) | 0, 0, DGRID - 1);
          const ddy = clamp(((ny + WORLD_RADIUS) / DCELL) | 0, 0, DGRID - 1);
          const di = ddy * DGRID + ddx;
          if (density[di] < 255) density[di]++;
          this.spawn(
            nx, ny,
            angle + (Math.random() - 0.5) * 0.9,
            this.as[i],
            Math.max(0.05, energy * 0.5 - DIVISION_COST),
          );
          energy = Math.max(0.05, energy * 0.5 - DIVISION_COST);
        }
      }

      this.ax[i] = x;
      this.ay[i] = y;
      this.aa[i] = angle;
      this.ae[i] = energy;
      this.at[i] = timer;
      i++;
    }

    this.syncTexture();
  }

  kill(i) {
    const last = --this.count;
    if (i === last) return;
    this.ax[i] = this.ax[last];
    this.ay[i] = this.ay[last];
    this.aa[i] = this.aa[last];
    this.ae[i] = this.ae[last];
    this.at[i] = this.at[last];
    this.as[i] = this.as[last];
  }

  diffuse(dt) {
    const n = this.nutrient, n2 = this.nutrientTmp;
    const a = this.antibiotic, a2 = this.antibioticTmp;
    const mask = this.mask;
    const alphaN = (NUTRIENT_DIFFUSION * dt) / (CELL * CELL);
    const alphaA = (ANTIBIOTIC_DIFFUSION * dt) / (CELL * CELL);
    const decay = 1 - ANTIBIOTIC_DECAY * dt;

    // The disc touches the texture border, so iterate every cell and guard the
    // stencil. Missing/outside neighbours mirror the cell itself (zero flux),
    // otherwise the rim slowly drains nutrient into the black background.
    for (let gy = 0; gy < GRID; gy++) {
      const row = gy * GRID;
      for (let gx = 0; gx < GRID; gx++) {
        const i = row + gx;
        if (!mask[i]) {
          n2[i] = 0;
          a2[i] = 0;
          continue;
        }
        const l = gx > 0 && mask[i - 1] ? i - 1 : i;
        const rr = gx < GRID - 1 && mask[i + 1] ? i + 1 : i;
        const d = gy > 0 && mask[i - GRID] ? i - GRID : i;
        const u = gy < GRID - 1 && mask[i + GRID] ? i + GRID : i;
        const lapN = n[l] + n[rr] + n[d] + n[u] - 4 * n[i];
        const lapA = a[l] + a[rr] + a[d] + a[u] - 4 * a[i];
        n2[i] = n[i] + alphaN * lapN;
        a2[i] = (a[i] + alphaA * lapA) * decay;
      }
    }
    this.nutrient = n2;
    this.nutrientTmp = n;
    this.antibiotic = a2;
    this.antibioticTmp = a;
  }

  updateDisks(dt) {
    for (let d = this.disks.length - 1; d >= 0; d--) {
      const disk = this.disks[d];
      disk.life -= dt;
      if (disk.life <= 0) {
        this.disks.splice(d, 1);
        continue;
      }
      this.stampDisk(disk, Math.min(1, disk.life / 8));
    }
  }

  stampDisk(disk, strength) {
    const ab = this.antibiotic;
    const r = disk.r;
    const x0 = Math.max(0, ((disk.x - r + WORLD_RADIUS) / CELL) | 0);
    const x1 = Math.min(GRID - 1, ((disk.x + r + WORLD_RADIUS) / CELL) | 0);
    const y0 = Math.max(0, ((disk.y - r + WORLD_RADIUS) / CELL) | 0);
    const y1 = Math.min(GRID - 1, ((disk.y + r + WORLD_RADIUS) / CELL) | 0);
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        const x = -WORLD_RADIUS + (gx + 0.5) * CELL;
        const y = -WORLD_RADIUS + (gy + 0.5) * CELL;
        // Saturated reservoir inside the disk; the profile outside is pure diffusion.
        if ((x - disk.x) ** 2 + (y - disk.y) ** 2 > r * r) continue;
        const i = gy * GRID + gx;
        if (strength > ab[i]) ab[i] = strength;
      }
    }
  }

  syncTexture() {
    const data = this.fieldData;
    const n = this.nutrient;
    const a = this.antibiotic;
    for (let i = 0; i < n.length; i++) {
      const p = i * 4;
      data[p] = clamp(n[i], 0, 1) * 255;
      data[p + 1] = clamp(a[i], 0, 1) * 255;
      data[p + 2] = 0;
      data[p + 3] = 255;
    }
    this.fieldTexture.needsUpdate = true;
  }

  stats() {
    let nutrient = 0;
    const n = this.nutrient;
    for (let i = 0; i < n.length; i++) {
      if (this.mask[i]) nutrient += n[i];
    }
    return {
      time: this.time,
      population: this.count,
      nutrient: this.maskCount ? nutrient / this.maskCount : 0,
      disks: this.disks.length,
      preset: this.preset,
      presetLabel: PRESETS[this.preset]?.label ?? this.preset,
    };
  }
}

export { PRESETS, MAX_AGENTS };
