import './style.css';
import { PetriSim } from './sim.js';
import { PetriRenderer } from './render.js';

const canvas = document.getElementById('scene');
const sim = new PetriSim();
const renderer = new PetriRenderer(canvas, sim);

const $ = (id) => document.getElementById(id);
const ui = {
  time: $('stat-time'),
  pop: $('stat-pop'),
  food: $('stat-food'),
  fps: $('stat-fps'),
  pause: $('btn-pause'),
  reset: $('btn-reset'),
  boot: $('boot'),
  legendB: $('legend-b'),
};

let paused = false;
let simSpeed = 1;
let last = performance.now();
let accumulator = 0;
let fps = 60;
let uiClock = 0;
let elapsed = 0;
let painting = false;
let lastPaint = 0;

const STEP = 1 / 60;

function setPaused(value) {
  paused = value;
  ui.pause.textContent = paused ? 'Продолжить' : 'Пауза';
  ui.pause.classList.toggle('active', paused);
  if (!paused) last = performance.now();
}

function resetTo(preset) {
  sim.reset(preset);
  paused = false;
  setPaused(false);
  accumulator = 0;
  last = performance.now();
  document.querySelectorAll('[data-preset]').forEach((b) => {
    b.classList.toggle('active', b.dataset.preset === preset);
  });
  ui.legendB.style.opacity = preset === 'competition' || preset === 'lawn' ? '1' : '0.35';
}

// ---------- pointer interaction ----------

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('pointerdown', (e) => {
  const p = renderer.screenToWorld(e.clientX, e.clientY);
  if (!p) return;
  if (e.button === 2) {
    sim.addDisk(p.x, p.y);
    return;
  }
  painting = true;
  sim.inoculate(p.x, p.y);
  lastPaint = performance.now();
  canvas.setPointerCapture(e.pointerId);
});

canvas.addEventListener('pointermove', (e) => {
  if (!painting) return;
  const now = performance.now();
  if (now - lastPaint < 70) return;
  lastPaint = now;
  const p = renderer.screenToWorld(e.clientX, e.clientY);
  if (p) sim.inoculate(p.x, p.y, 0, 8);
});

const endPaint = () => { painting = false; };
canvas.addEventListener('pointerup', endPaint);
canvas.addEventListener('pointercancel', endPaint);
canvas.addEventListener('pointerleave', endPaint);

// ---------- ui ----------

document.querySelectorAll('[data-preset]').forEach((button) => {
  button.addEventListener('click', () => resetTo(button.dataset.preset));
});
ui.pause.addEventListener('click', () => setPaused(!paused));
ui.reset.addEventListener('click', () => resetTo(sim.preset));

// Keep keyboard shortcuts from re-triggering a focused button.
document.querySelectorAll('button').forEach((button) => {
  button.addEventListener('click', () => button.blur());
});

const isSpace = (e) => e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar';

window.addEventListener('keydown', (e) => {
  if (isSpace(e)) {
    e.preventDefault();
    setPaused(!paused);
  } else if (e.key === 'r' || e.key === 'R' || e.key === 'к' || e.key === 'К') {
    e.preventDefault();
    resetTo(sim.preset);
  } else if (e.key === '1') resetTo('colony');
  else if (e.key === '2') resetTo('competition');
  else if (e.key === '3') resetTo('lawn');
});

window.addEventListener('keyup', (e) => {
  if (isSpace(e)) e.preventDefault();
});

// Simulation speed buttons – handy for timelapses.
const speedButton = $('btn-speed');
const SPEEDS = [1, 2, 5];
speedButton.addEventListener('click', () => {
  simSpeed = SPEEDS[(SPEEDS.indexOf(simSpeed) + 1) % SPEEDS.length];
  speedButton.textContent = `×${simSpeed}`;
});

function formatTime(t) {
  const s = Math.floor(t);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function updateHud() {
  const s = sim.stats();
  ui.time.textContent = formatTime(s.time);
  ui.pop.textContent = s.population.toLocaleString('ru-RU');
  ui.food.textContent = `${Math.round(s.nutrient * 100)}%`;
  ui.fps.textContent = Math.round(fps);
}

// ---------- main loop ----------

function frame(now) {
  requestAnimationFrame(frame);

  const raw = (now - last) / 1000;
  last = now;
  const dt = Math.min(raw, 0.1);
  if (raw > 0.0005 && raw < 0.5) {
    fps += (1 / raw - fps) * 0.06;
  }
  elapsed += dt;

  if (!paused) {
    accumulator += dt * simSpeed;
    let steps = 0;
    while (accumulator >= STEP && steps < 8) {
      sim.step(STEP);
      accumulator -= STEP;
      steps++;
    }
    if (steps === 8) accumulator = 0;
  }

  renderer.update(sim, elapsed);

  uiClock += dt;
  if (uiClock > 0.2) {
    uiClock = 0;
    updateHud();
  }
}

requestAnimationFrame((t) => {
  last = t;
  frame(t);
  ui.boot.classList.add('done');
  setTimeout(() => ui.boot.remove(), 700);
});

const resize = () => {
  renderer.resize();
};
window.addEventListener('orientationchange', resize);

// Handy for debugging / scripted captures.
window.__petri = { sim, renderer, setPaused, resetTo, get paused() { return paused; } };
