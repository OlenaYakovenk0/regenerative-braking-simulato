// Quasi-steady permanent-magnet DC machine and a rigid solid-disk flywheel.
// UI inputs carry explicit units; calculations and time-series data use SI.
export const MAXON_DCX22L_PRESET = Object.freeze({
  resistanceOhm: 7.25,
  motorConstant: 0.0452, // N·m/A (numerically equal to V·s/rad in SI)
  rotorInertiaGcm2: 8.85,
  noLoadCurrentMa: 9.89,
  noLoadSpeedRpm: 5060,
  currentLimitA: 0.658, // rated continuous current, chosen as a conservative model limit
  maxSpeedRpm: 7160,
  diskMassG: 50,
  diskRadiusCm: 3,
  initialSpeedRadS: 400,
  cutoffSpeedRadS: 20,
  currentGain: 0.0003, // A·s/rad
  converterEfficiency: 0.95,
  frictionMultiplier: 1,
});

export const BRAKING_MODES = Object.freeze(['coast', 'dynamic', 'regenerative']);
export const ENERGY_KEYS = Object.freeze([
  'recoveredEnergyJ', 'windingLossJ', 'frictionLossJ', 'resistorLossJ', 'converterLossJ',
]);

export function deriveParameters(p) {
  if (Object.keys(MAXON_DCX22L_PRESET).some(key => !Number.isFinite(p[key]))) {
    throw new Error('Усі параметри мають бути скінченними числами.');
  }
  const positive = ['resistanceOhm', 'motorConstant', 'rotorInertiaGcm2', 'noLoadCurrentMa',
    'noLoadSpeedRpm', 'currentLimitA', 'maxSpeedRpm', 'initialSpeedRadS', 'cutoffSpeedRadS', 'frictionMultiplier'];
  if (positive.some(key => p[key] <= 0) || p.diskMassG < 0 || p.diskRadiusCm < 0 || p.currentGain < 0) {
    throw new Error('Опір, константа двигуна, інерція ротора, параметри холостого ходу, ліміти, швидкості та множник тертя мають бути додатними; параметри диска й α — невід’ємними.');
  }
  if (p.cutoffSpeedRadS >= p.initialSpeedRadS) throw new Error('Потрібно 0 < ωf < ω₀.');
  if (p.converterEfficiency < 0 || p.converterEfficiency > 1) throw new Error('Потрібно 0 ≤ ηc ≤ 1.');
  if (p.initialSpeedRadS > p.maxSpeedRpm * 2 * Math.PI / 60 || p.noLoadSpeedRpm > p.maxSpeedRpm) {
    throw new Error('Швидкість перевищує заданий механічний ліміт двигуна.');
  }

  const rotorInertiaKgM2 = p.rotorInertiaGcm2 * 1e-7;
  const diskInertiaKgM2 = 0.5 * (p.diskMassG / 1000) * (p.diskRadiusCm / 100) ** 2;
  const totalInertiaKgM2 = rotorInertiaKgM2 + diskInertiaKgM2;
  const viscousFriction = p.frictionMultiplier * p.motorConstant * (p.noLoadCurrentMa / 1000)
    / (p.noLoadSpeedRpm * 2 * Math.PI / 60);
  const initialKineticEnergyJ = 0.5 * totalInertiaKgM2 * p.initialSpeedRadS ** 2;
  const cutoffKineticEnergyJ = 0.5 * totalInertiaKgM2 * p.cutoffSpeedRadS ** 2;
  const removedKineticEnergyJ = 0.5 * totalInertiaKgM2
    * (p.initialSpeedRadS - p.cutoffSpeedRadS) * (p.initialSpeedRadS + p.cutoffSpeedRadS);
  const shortCircuitGain = p.motorConstant / p.resistanceOhm;
  const maxCurrentGain = Math.min(shortCircuitGain, p.currentLimitA / p.initialSpeedRadS);
  if (![totalInertiaKgM2, viscousFriction, initialKineticEnergyJ, cutoffKineticEnergyJ,
    removedKineticEnergyJ, shortCircuitGain, maxCurrentGain].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error('Параметри виходять за чисельні межі моделі.');
  }
  if (p.currentGain > shortCircuitGain) throw new Error('Потрібно α ≤ k/R: інакше модель потребує зовнішнього живлення.');
  if (p.currentGain > maxCurrentGain) throw new Error('Початковий струм αω₀ перевищує заданий ліміт.');

  return { rotorInertiaKgM2, diskInertiaKgM2, totalInertiaKgM2, viscousFriction,
    initialKineticEnergyJ, cutoffKineticEnergyJ, removedKineticEnergyJ, maxCurrentGain };
}

function electricalState(p, gain, speedRadS) {
  const currentA = gain * speedRadS;
  // Nonnegative under the validated generator/short-circuit condition.
  const terminalVoltageV = Math.max(0, p.motorConstant - p.resistanceOhm * gain) * speedRadS;
  return { currentA, terminalVoltageV, terminalPowerW: terminalVoltageV * currentA };
}

export function simulate(p, mode = 'regenerative', derived = deriveParameters(p), samples = 601) {
  if (!BRAKING_MODES.includes(mode)) throw new Error('Невідомий режим гальмування.');
  if (!Number.isInteger(samples) || samples < 2 || samples > 20001) throw new Error('Некоректна кількість відліків.');
  const gain = mode === 'coast' ? 0 : p.currentGain;
  const decayRate = (derived.viscousFriction + p.motorConstant * gain) / derived.totalInertiaKgM2;
  const logSpeedRatio = Math.log1p((p.initialSpeedRadS - p.cutoffSpeedRadS) / p.cutoffSpeedRadS);
  const durationS = logSpeedRatio / decayRate;
  const steps = Math.max(samples - 1, Math.ceil(logSpeedRatio * 80));
  if (steps > 20000 || !Number.isFinite(durationS) || durationS <= 0) throw new Error('Параметри виходять за чисельні межі моделі.');
  const dt = durationS / steps;
  // State: speed, recovered energy, winding, friction, external resistor, converter losses.
  let state = [p.initialSpeedRadS, 0, 0, 0, 0, 0];
  const rhs = ([speed]) => {
    const { currentA, terminalPowerW } = electricalState(p, gain, speed);
    return [-decayRate * speed,
      mode === 'regenerative' ? p.converterEfficiency * terminalPowerW : 0,
      p.resistanceOhm * currentA ** 2,
      derived.viscousFriction * speed ** 2,
      mode === 'dynamic' ? terminalPowerW : 0,
      mode === 'regenerative' ? (1 - p.converterEfficiency) * terminalPowerW : 0];
  };
  const offset = (y, slope, h) => y.map((value, i) => value + h * slope[i]);
  const series = [];
  for (let step = 0; step <= steps; step++) {
    const [speedRadS, ...energies] = state;
    const kineticEnergyJ = 0.5 * derived.totalInertiaKgM2 * speedRadS ** 2;
    const sample = { timeS: step === steps ? durationS : step * dt, speedRadS, kineticEnergyJ,
      ...Object.fromEntries(ENERGY_KEYS.map((key, i) => [key, energies[i]])),
      ...electricalState(p, gain, speedRadS) };
    if (!Object.values(sample).every(Number.isFinite)) throw new Error('Чисельне переповнення під час інтегрування.');
    series.push(sample);
    if (step === steps) break;
    const k1 = rhs(state), k2 = rhs(offset(state, k1, dt / 2));
    const k3 = rhs(offset(state, k2, dt / 2)), k4 = rhs(offset(state, k3, dt));
    state = state.map((value, i) => value + dt * (k1[i] + 2*k2[i] + 2*k3[i] + k4[i]) / 6);
  }
  const end = series.at(-1);
  const dissipatedOrRecovered = ENERGY_KEYS.reduce((sum, key) => sum + end[key], 0);
  const energyBalanceResidualJ = derived.initialKineticEnergyJ - end.kineticEnergyJ - dissipatedOrRecovered;
  return { ...end, durationS, recoveryPercent: 100 * (end.recoveredEnergyJ / derived.removedKineticEnergyJ),
    energyBalanceResidualJ, series };
}

export function calculateSweep(p, derived = deriveParameters(p)) {
  const { viscousFriction: b, maxCurrentGain } = derived;
  const k = p.motorConstant, R = p.resistanceOhm;
  const recoveryPercent = gain => 100 * p.converterEfficiency * gain * Math.max(0, k - R * gain) / (b + k * gain);
  // Rationalized form avoids cancellation when b is large; alpha* <= k/(2R).
  const unconstrainedOptimum = (k / R) / (1 + Math.sqrt(1 + (k * k) / (R * b)));
  const optimalCurrentGain = p.converterEfficiency === 0 ? 0 : Math.min(maxCurrentGain, unconstrainedOptimum);
  const points = Array.from({ length: 121 }, (_, index) => {
    const currentGain = maxCurrentGain * (index / 120);
    return { currentGain, initialCurrentA: currentGain * p.initialSpeedRadS, recoveryPercent: recoveryPercent(currentGain) };
  });
  const optimalRecoveryPercent = recoveryPercent(optimalCurrentGain);
  if (!Number.isFinite(optimalRecoveryPercent) || points.some(point => !Number.isFinite(point.recoveryPercent))) {
    throw new Error('Чисельне переповнення під час пошуку оптимуму.');
  }
  return { points, optimalCurrentGain, optimalRecoveryPercent };
}

export function runSimulation(p) {
  const derived = deriveParameters(p);
  return { derived, ...Object.fromEntries(BRAKING_MODES.map(mode => [mode, simulate(p, mode, derived)])),
    sweep: calculateSweep(p, derived) };
}
