import { describe, expect, it } from 'vitest';
import { PetriSim, WORLD_RADIUS } from '../src/sim.js';

const STEP = 1 / 60;

function inside(sim) {
  for (let i = 0; i < sim.count; i++) {
    if (Math.hypot(sim.ax[i], sim.ay[i]) > WORLD_RADIUS + 0.001) return false;
  }
  return true;
}

describe('PetriSim', () => {
  it('seeds a colony on the agar', () => {
    const sim = new PetriSim();
    const s = sim.stats();
    expect(s.population).toBeGreaterThan(0);
    expect(s.nutrient).toBeCloseTo(1, 2);
    expect(inside(sim)).toBe(true);
  });

  it('grows and consumes nutrient', () => {
    const sim = new PetriSim();
    const start = sim.count;
    for (let i = 0; i < 900; i++) sim.step(STEP);
    expect(sim.count).toBeGreaterThan(start * 3);
    expect(sim.stats().nutrient).toBeLessThan(0.999);
    expect(inside(sim)).toBe(true);
  });

  it('keeps the plate closed: nutrient does not leak at the rim', () => {
    const sim = new PetriSim();
    const before = sim.stats().nutrient;
    for (let i = 0; i < 120; i++) sim.diffuse(STEP);
    expect(sim.stats().nutrient).toBeCloseTo(before, 3);
  });

  it('kills cells under an antibiotic disk', () => {
    const sim = new PetriSim();
    sim.reset('colony');
    sim.addDisk(0, 0);
    for (let i = 0; i < 240; i++) sim.step(STEP);
    expect(sim.disks).toHaveLength(1);

    let nearCenter = 0;
    for (let i = 0; i < sim.count; i++) {
      if (Math.hypot(sim.ax[i], sim.ay[i]) < 1.2) nearCenter++;
    }
    expect(nearCenter).toBe(0);
  });

  it('runs both colonies of the competition preset', () => {
    const sim = new PetriSim();
    sim.reset('competition');
    let strainB = 0;
    for (let i = 0; i < sim.count; i++) strainB += sim.as[i];
    expect(strainB).toBeGreaterThan(0);
    expect(strainB).toBeLessThan(sim.count);
  });
});
