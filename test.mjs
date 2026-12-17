import assert from 'node:assert/strict';
import { MAXON_DCX22L_PRESET as preset, BRAKING_MODES, ENERGY_KEYS,
  deriveParameters, runSimulation, simulate } from './model.mjs';

const close = (actual, expected, relative = 1e-8, absolute = 1e-12) => {
  assert.ok(Math.abs(actual - expected) <= absolute + relative * Math.abs(expected),
    `Expected ${expected}, got ${actual}`);
};

function checkPhysics(p, result = runSimulation(p)) {
  const d = result.derived;
  const k = p.motorConstant, R = p.resistanceOhm, b = d.viscousFriction;
  const removed = d.removedKineticEnergyJ;
  for (const mode of BRAKING_MODES) {
    const simulation = result[mode];
    const a = mode === 'coast' ? 0 : p.currentGain;
    const denominator = b + k * a;
    const terminalPowerCoefficient = a * Math.max(0, k - R * a);
    close(simulation.durationS, d.totalInertiaKgM2 / denominator * Math.log(p.initialSpeedRadS / p.cutoffSpeedRadS));
    close(simulation.speedRadS, p.cutoffSpeedRadS, 2e-7);
    close(simulation.windingLossJ, removed * R * a * a / denominator, 2e-7);
    close(simulation.frictionLossJ, removed * b / denominator, 2e-7);
    close(simulation.recoveredEnergyJ, mode === 'regenerative' ? removed * p.converterEfficiency * terminalPowerCoefficient / denominator : 0, 2e-7);
    close(simulation.resistorLossJ, mode === 'dynamic' ? removed * terminalPowerCoefficient / denominator : 0, 2e-7);
    close(simulation.converterLossJ, mode === 'regenerative' ? removed * (1 - p.converterEfficiency) * terminalPowerCoefficient / denominator : 0, 2e-7);
    close(simulation.series[0].kineticEnergyJ, d.initialKineticEnergyJ);
    for (let i = 0; i < simulation.series.length; i++) {
      const sample = simulation.series[i];
      const accounted = sample.kineticEnergyJ + ENERGY_KEYS.reduce((sum, key) => sum + sample[key], 0);
      close(accounted, d.initialKineticEnergyJ, 2e-7);
      close(sample.speedRadS, p.initialSpeedRadS * Math.exp(-denominator / d.totalInertiaKgM2 * sample.timeS), 2e-7);
      close(sample.currentA, a * sample.speedRadS);
      close(sample.terminalVoltageV + R * sample.currentA, k * sample.speedRadS);
      assert.ok(sample.currentA <= p.currentLimitA * (1 + 1e-12));
      assert.ok(sample.terminalVoltageV >= 0 && sample.terminalPowerW >= 0);
      for (const key of ENERGY_KEYS) {
        assert.ok(sample[key] >= 0);
        if (i) assert.ok(sample[key] >= simulation.series[i - 1][key]);
      }
      if (i) assert.ok(sample.speedRadS <= simulation.series[i - 1].speedRadS);
    }
    assert.ok(simulation.recoveryPercent >= 0 && simulation.recoveryPercent <= 100 + 1e-5);
  }
  assert.equal(result.dynamic.durationS, result.regenerative.durationS);
  close(result.dynamic.resistorLossJ, result.regenerative.recoveredEnergyJ + result.regenerative.converterLossJ);
  assert.ok(result.coast.durationS >= result.regenerative.durationS);
  assert.ok(result.sweep.optimalRecoveryPercent + 1e-5 >= result.regenerative.recoveryPercent);
  for (const point of result.sweep.points) assert.ok(result.sweep.optimalRecoveryPercent + 1e-9 >= point.recoveryPercent);
  assert.ok(result.sweep.optimalCurrentGain <= d.maxCurrentGain);
  return result;
}

const r = checkPhysics(preset);
close(r.regenerative.recoveryPercent, 85.13214436);
close(r.regenerative.durationS, 4.86371598);
close(r.coast.durationS, 83.03951057);
close(r.derived.totalInertiaKgM2, 2.3385e-5);
close(r.derived.removedKineticEnergyJ, 1.866123);
close(r.derived.cutoffKineticEnergyJ, 0.004677);
close(r.regenerative.series[0].terminalVoltageV, 17.21);
close(r.regenerative.terminalVoltageV, 0.8605);
close(r.sweep.optimalRecoveryPercent, 85.1573673627);
const optimum = checkPhysics({ ...preset, currentGain: r.sweep.optimalCurrentGain });
close(optimum.regenerative.recoveryPercent, r.sweep.optimalRecoveryPercent);

assert.equal(checkPhysics({ ...preset, converterEfficiency: 0 }).regenerative.recoveredEnergyJ, 0);
assert.equal(checkPhysics({ ...preset, currentGain: 0 }).regenerative.recoveredEnergyJ, 0);
assert.equal(checkPhysics({ ...preset, converterEfficiency: 1 }).regenerative.converterLossJ, 0);
assert.equal(checkPhysics({ ...preset, diskMassG: 0, diskRadiusCm: 0 }).derived.diskInertiaKgM2, 0);
const currentLimited = checkPhysics({ ...preset, currentLimitA: 0.05, currentGain: 0.0001 });
close(currentLimited.sweep.optimalCurrentGain, currentLimited.derived.maxCurrentGain);
checkPhysics({ ...preset, currentLimitA: 0.05, currentGain: currentLimited.sweep.optimalCurrentGain });
const shortCircuit = checkPhysics({ ...preset, currentLimitA: 10, currentGain: preset.motorConstant / preset.resistanceOhm });
close(shortCircuit.regenerative.recoveredEnergyJ, 0);
close(shortCircuit.regenerative.terminalVoltageV, 0);
checkPhysics({ ...preset, cutoffSpeedRadS: 399.9 });
checkPhysics({ ...preset, cutoffSpeedRadS: 0.001 });

for (const changes of [
  { currentGain: 0.01 }, { currentGain: 0.003 }, { cutoffSpeedRadS: 500 }, { cutoffSpeedRadS: 0 },
  { initialSpeedRadS: 800 }, { noLoadSpeedRpm: 8000 }, { converterEfficiency: 1.01 },
  { resistanceOhm: 0 }, { motorConstant: -1 }, { diskRadiusCm: -1 }, { frictionMultiplier: 0 },
  { diskMassG: Infinity }, { noLoadCurrentMa: NaN }, { rotorInertiaGcm2: undefined },
]) assert.throws(() => runSimulation({ ...preset, ...changes }));

assert.throws(() => simulate(preset, 'invalid'));
assert.throws(() => simulate(preset, 'coast', deriveParameters(preset), 1));

// Deterministic sweep over varied inertias, current gains, efficiencies, and drag.
for (let i = 1; i <= 24; i++) {
  const p = { ...preset, diskMassG: i * 8, diskRadiusCm: 1 + i / 8,
    initialSpeedRadS: 150 + 15 * i, cutoffSpeedRadS: 5 + i,
    frictionMultiplier: 0.1 + i / 6, converterEfficiency: i / 24,
    currentGain: 0.00004 * i };
  checkPhysics(p);
}
console.log('PASS: all three modes, analytical energy and speed, every-sample conservation, 24 varied cases, constraints, optimum, and physical edge cases.');
