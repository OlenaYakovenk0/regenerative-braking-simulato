import { MAXON_DCX22L_PRESET, BRAKING_MODES, ENERGY_KEYS, runSimulation } from './model.mjs';

const byId = id => document.getElementById(id);
const fieldsByGroup = {
  motor: [
    ['resistanceOhm', 'Опір обмотки R', 'Ом'],
    ['motorConstant', 'Константа моменту та ЕРС k', 'Н·м/А; В·с/рад у SI'],
    ['rotorInertiaGcm2', 'Момент інерції ротора', 'г·см²'],
    ['noLoadCurrentMa', 'Струм холостого ходу', 'мА'],
    ['noLoadSpeedRpm', 'Швидкість холостого ходу', 'об/хв'],
    ['currentLimitA', 'Заданий ліміт струму', 'А'],
    ['maxSpeedRpm', 'Механічний ліміт швидкості', 'об/хв'],
  ],
  mechanical: [
    ['diskMassG', 'Маса суцільного диска', 'г'],
    ['diskRadiusCm', 'Радіус диска', 'см'],
    ['initialSpeedRadS', 'Початкова кутова швидкість ω₀', 'рад/с'],
    ['cutoffSpeedRadS', 'Порогова кутова швидкість ωf', 'рад/с'],
  ],
  control: [
    ['currentGain', 'Коефіцієнт закону струму α', 'А·с/рад'],
    ['converterEfficiency', 'ККД DC/DC ηc', '0–1'],
    ['frictionMultiplier', 'Множник в’язкого тертя', 'безрозмірний'],
  ],
};

for (const [group, fields] of Object.entries(fieldsByGroup)) {
  for (const [key, label, unit] of fields) {
    const row = document.createElement('div');
    row.className = 'field';
    const inputLabel = document.createElement('label');
    inputLabel.htmlFor = key;
    inputLabel.textContent = label;
    const unitLabel = document.createElement('span');
    unitLabel.className = 'unit';
    unitLabel.textContent = unit;
    inputLabel.append(unitLabel);
    const input = document.createElement('input');
    Object.assign(input, { type: 'number', required: true, step: 'any', min: '0', id: key, name: key,
      value: MAXON_DCX22L_PRESET[key] });
    if (key === 'converterEfficiency') input.max = '1';
    row.append(inputLabel, input);
    byId(group).append(row);
  }
}

const energyStyles = {
  recoveredEnergyJ: { color: '#b42c1c', label: 'На виході DC/DC' },
  windingLossJ: { color: '#a84d18', label: 'Втрати в обмотці' },
  frictionLossJ: { color: '#edb866', label: 'Тертя', darkText: true },
  resistorLossJ: { color: '#663226', label: 'Гальмівний резистор' },
  converterLossJ: { color: '#df753a', label: 'Втрати DC/DC', darkText: true },
};
const modeLabels = { coast: 'Вибіг', dynamic: 'Динамічне гальмування', regenerative: 'Рекуперативне гальмування' };
const palette = { red: '#b42c1c', orange: '#a84d18', dark: '#553024', gold: '#98631b', axis: '#75574c', grid: '#eddcd3' };
let lastResult = null;
let activeParameters = { ...MAXON_DCX22L_PRESET };
const formatNumber = (value, decimals = 3) => Number(value).toLocaleString('uk-UA', {
  minimumFractionDigits: decimals, maximumFractionDigits: decimals,
});
const scientific = value => value.toExponential(3);
const readParameters = () => Object.fromEntries(Object.keys(MAXON_DCX22L_PRESET)
  .map(key => [key, byId(key).valueAsNumber]));

function makeLegend(container, items) {
  container.replaceChildren();
  for (const { label, color, dash, point } of items) {
    const item = document.createElement('span');
    const marker = document.createElement('i');
    if (point) marker.className = 'point-marker';
    else if (dash?.length) marker.className = 'dashed-marker';
    marker.style.setProperty('--marker-color', color);
    item.append(marker, document.createTextNode(label));
    container.append(item);
  }
}

function updateResults() {
  const { derived: d, coast, regenerative, sweep } = lastResult;
  const p = activeParameters;
  byId('eta').textContent = formatNumber(regenerative.recoveryPercent, 2) + '%';
  byId('energy').textContent = formatNumber(regenerative.recoveredEnergyJ) + ' із ' + formatNumber(d.removedKineticEnergyJ) + ' Дж';
  byId('time').textContent = formatNumber(regenerative.durationS, 2) + ' с';
  byId('coastTime').textContent = 'Вибіг: ' + formatNumber(coast.durationS, 2) + ' с';
  byId('current').textContent = formatNumber(p.currentGain * p.initialSpeedRadS) + ' А';
  byId('currentLimit').textContent = 'Заданий ліміт: ' + formatNumber(p.currentLimitA) + ' А';
  byId('deltaE').textContent = 'ΔE = ' + formatNumber(d.removedKineticEnergyJ) + ' Дж';
  const equivalentResistance = p.currentGain === 0 ? '∞ (розімкнено)' :
    formatNumber(Math.max(0, p.motorConstant / p.currentGain - p.resistanceOhm), 2) + ' Ом';
  byId('derived').replaceChildren();
  for (const [label, value] of [
    ['J ротора', scientific(d.rotorInertiaKgM2) + ' кг·м²'],
    ['J маховика', scientific(d.diskInertiaKgM2) + ' кг·м²'],
    ['J сумарний', scientific(d.totalInertiaKgM2) + ' кг·м²'],
    ['b, оцінка', scientific(d.viscousFriction) + ' Н·м·с/рад'],
    ['E початкова', formatNumber(d.initialKineticEnergyJ) + ' Дж'],
    ['E залишкова при ωf', formatNumber(d.cutoffKineticEnergyJ, 4) + ' Дж'],
    ['ΔE відібрана', formatNumber(d.removedKineticEnergyJ) + ' Дж'],
    ['Напруга генератора при ω₀', formatNumber(regenerative.series[0].terminalVoltageV, 3) + ' В'],
    ['Напруга генератора при ωf', formatNumber(regenerative.terminalVoltageV, 3) + ' В'],
    ['Екв. зовнішній резистор', equivalentResistance],
  ]) {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    byId('derived').append(dt, dd);
  }

  byId('bars').replaceChildren();
  for (const mode of BRAKING_MODES) {
    const row = document.createElement('div');
    row.className = 'bar-row';
    const label = document.createElement('span');
    label.textContent = modeLabels[mode];
    const stack = document.createElement('div');
    stack.className = 'stack';
    for (const key of ENERGY_KEYS) {
      const value = lastResult[mode][key];
      const percent = 100 * (value / d.removedKineticEnergyJ);
      if (percent <= 0) continue;
      const style = energyStyles[key];
      const segment = document.createElement('div');
      segment.className = 'segment' + (style.darkText ? ' dark-text' : '');
      segment.style.width = percent + '%';
      segment.style.background = style.color;
      segment.title = style.label + ': ' + formatNumber(value) + ' Дж (' + formatNumber(percent, 1) + '%)';
      if (percent > 13) segment.textContent = formatNumber(percent, 1) + '%';
      stack.append(segment);
    }
    row.append(label, stack);
    byId('bars').append(row);
  }
  makeLegend(byId('balanceLegend'), ENERGY_KEYS.map(key => energyStyles[key]));
  const maxResidual = Math.max(...BRAKING_MODES.map(mode => Math.abs(lastResult[mode].energyBalanceResidualJ)));
  byId('balanceCheck').textContent = 'Максимальна абсолютна нев’язка енергетичного балансу: ' +
    scientific(maxResidual) + ' Дж (' + scientific(100 * maxResidual / d.removedKineticEnergyJ) + '% від ΔE).';

  byId('resultsTable').replaceChildren();
  for (const mode of BRAKING_MODES) {
    const row = document.createElement('tr');
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.textContent = modeLabels[mode];
    row.append(heading);
    for (const value of [lastResult[mode].durationS, ...ENERGY_KEYS.map(key => lastResult[mode][key])]) {
      const cell = document.createElement('td');
      cell.textContent = formatNumber(value);
      row.append(cell);
    }
    byId('resultsTable').append(row);
  }
  byId('optimum').textContent = p.converterEfficiency === 0 ?
    'За ηc = 0 енергія на виході перетворювача дорівнює нулю для всіх допустимих струмів.' :
    'Аналітичний максимум за заданих обмежень: ' + formatNumber(sweep.optimalRecoveryPercent, 2) +
      '% при α = ' + sweep.optimalCurrentGain.toPrecision(4) + ' А·с/рад (I₀ = ' +
      formatNumber(sweep.optimalCurrentGain * p.initialSpeedRadS) + ' А). Поточна частка: ' +
      formatNumber(regenerative.recoveryPercent, 2) + '%.';
  renderCharts();
}

function plot(canvas, curves, { xMax, yMax, xLabel, yLabel, point }) {
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  ctx.clearRect(0, 0, width, height);
  ctx.font = '11px system-ui';
  const tick = value => value === 0 ? '0' : Math.abs(value) >= 10000 || Math.abs(value) < 0.01 ?
    value.toExponential(1) : new Intl.NumberFormat('uk-UA', { maximumSignificantDigits: 3 }).format(value);
  const left = Math.max(48, ...Array.from({ length: 5 }, (_, i) => ctx.measureText(tick(yMax * i / 4)).width + 11));
  const right = 23, top = 25, bottom = height - 45;
  const plotWidth = Math.max(1, width - left - right), plotHeight = bottom - top;
  const X = x => left + x / xMax * plotWidth;
  const Y = y => bottom - y / yMax * plotHeight;
  ctx.fillStyle = palette.axis;
  ctx.strokeStyle = palette.grid;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = yMax * i / 4;
    ctx.beginPath(); ctx.moveTo(left, Y(y)); ctx.lineTo(width - right, Y(y)); ctx.stroke();
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText(tick(y), left - 6, Y(y));
    const x = xMax * i / 4;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillText(tick(x), X(x), bottom + 7);
  }
  ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(yLabel, left, 3);
  ctx.textAlign = 'right'; ctx.fillText(xLabel, width - right, bottom + 25);
  ctx.save();
  ctx.beginPath(); ctx.rect(left - 1, top - 2, plotWidth + 3, plotHeight + 4); ctx.clip();
  for (const curve of curves) {
    ctx.strokeStyle = curve.color; ctx.lineWidth = 2.3; ctx.setLineDash(curve.dash || []);
    ctx.beginPath();
    curve.data.forEach(([x, y], index) => index ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y)));
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.restore();
  if (point) {
    ctx.fillStyle = palette.dark;
    ctx.beginPath(); ctx.arc(X(point[0]), Y(point[1]), 4, 0, Math.PI * 2); ctx.fill();
  }
}

function renderCharts() {
  if (!lastResult) return;
  const { derived: d, coast, regenerative, sweep } = lastResult;
  const p = activeParameters;
  const xMax = byId('zoom').value === 'full' ? Math.max(coast.durationS, regenerative.durationS) :
    Math.min(Math.max(coast.durationS, regenerative.durationS), regenerative.durationS * 1.15);
  const speedCurves = [
    { label: 'Вибіг', color: palette.gold, dash: [6, 4], data: coast.series.map(s => [s.timeS, s.speedRadS]) },
    { label: 'Динамічне = рекуперативне', color: palette.red, data: regenerative.series.map(s => [s.timeS, s.speedRadS]) },
  ];
  plot(byId('speedChart'), speedCurves, { xMax, yMax: p.initialSpeedRadS, xLabel: 'Час, с', yLabel: 'ω, рад/с' });
  makeLegend(byId('speedLegend'), speedCurves);
  const energyCurves = [
    { label: 'Кінетична', color: palette.dark, data: regenerative.series.map(s => [s.timeS, s.kineticEnergyJ]) },
    { label: 'На виході DC/DC', color: palette.red, data: regenerative.series.map(s => [s.timeS, s.recoveredEnergyJ]) },
    { label: 'Сума втрат', color: palette.orange, dash: [5, 4],
      data: regenerative.series.map(s => [s.timeS, s.windingLossJ + s.frictionLossJ + s.converterLossJ]) },
  ];
  plot(byId('energyChart'), energyCurves, { xMax: regenerative.durationS, yMax: d.initialKineticEnergyJ, xLabel: 'Час, с', yLabel: 'Енергія, Дж' });
  makeLegend(byId('energyLegend'), energyCurves);
  const recoveryCurve = { label: 'Частка рекуперації', color: palette.red,
    data: sweep.points.map(s => [s.initialCurrentA, s.recoveryPercent]) };
  plot(byId('sweepChart'), [recoveryCurve], {
    xMax: d.maxCurrentGain * p.initialSpeedRadS, yMax: 100, xLabel: 'Початковий струм, А', yLabel: 'Частка, %',
    point: [p.currentGain * p.initialSpeedRadS, Math.max(0, Math.min(100, regenerative.recoveryPercent))],
  });
  makeLegend(byId('sweepLegend'), [recoveryCurve, { label: 'Поточний розрахунок', color: palette.dark, point: true }]);
}

function markPending() {
  byId('status').textContent = 'Параметри змінено. Обчисліть, щоб оновити графіки.';
  byId('status').hidden = false;
  byId('error').hidden = true;
  byId('export').disabled = true;
  byId('optimize').disabled = true;
}

function calculate() {
  try {
    const nextParameters = readParameters();
    const result = runSimulation(nextParameters);
    activeParameters = nextParameters;
    lastResult = result;
    byId('error').hidden = true;
    byId('status').hidden = true;
    byId('export').disabled = false;
    byId('optimize').disabled = nextParameters.converterEfficiency === 0;
    updateResults();
  } catch (error) {
    byId('error').textContent = error.message + (lastResult ? ' На графіках — попередній коректний розрахунок.' : '');
    byId('error').hidden = false;
    byId('export').disabled = true;
    byId('optimize').disabled = true;
  }
}

byId('params').addEventListener('input', markPending);
byId('params').addEventListener('submit', event => { event.preventDefault(); calculate(); });
byId('reset').addEventListener('click', () => {
  for (const [key, value] of Object.entries(MAXON_DCX22L_PRESET)) byId(key).value = value;
  calculate();
});
byId('optimize').addEventListener('click', () => {
  if (!lastResult) return;
  byId('currentGain').value = String(lastResult.sweep.optimalCurrentGain);
  calculate();
});
byId('zoom').addEventListener('change', renderCharts);
byId('export').addEventListener('click', () => {
  if (!lastResult) return;
  const columns = [
    ['time_s', 'timeS'], ['omega_rad_s', 'speedRadS'], ['kinetic_energy_J', 'kineticEnergyJ'],
    ['recovered_energy_J', 'recoveredEnergyJ'], ['winding_loss_J', 'windingLossJ'], ['friction_loss_J', 'frictionLossJ'],
    ['resistor_loss_J', 'resistorLossJ'], ['converter_loss_J', 'converterLossJ'], ['generator_current_A', 'currentA'],
    ['terminal_voltage_V', 'terminalVoltageV'], ['terminal_power_W', 'terminalPowerW'],
  ];
  const rows = [['mode', ...columns.map(([header]) => header)].join(',')];
  for (const mode of BRAKING_MODES) {
    for (const sample of lastResult[mode].series) rows.push([mode, ...columns.map(([, key]) => sample[key])].join(','));
  }
  const url = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'regenerative-braking-timeseries.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
const resizeObserver = new ResizeObserver(renderCharts);
for (const id of ['speedChart', 'energyChart', 'sweepChart']) resizeObserver.observe(byId(id));
calculate();
