"""Independent SciPy RK45 reference for the default regenerative-braking scenario.

The values are manufacturer specifications and explicit assumptions, not measured data.
Run with Python 3, NumPy and SciPy. CSV outputs use SI units.
"""
import csv
from pathlib import Path

import numpy as np
from scipy.integrate import solve_ivp

# Maxon DCX 22 L (DCX22L01EBSL637), 24 V.
R, L, k, J_rotor = 7.25, 0.746e-3, 45.2e-3, 8.85e-7
I_no_load, no_load_rpm, current_limit = 9.89e-3, 5060, 0.658
max_speed_rpm = 7160
b = k * I_no_load / (no_load_rpm * 2 * np.pi / 60)
# Assumed solid disk, speed interval, proportional current law, DC/DC efficiency.
disk_mass, disk_radius = 0.05, 0.03
J = J_rotor + 0.5 * disk_mass * disk_radius**2
omega_initial, omega_cutoff = 400.0, 20.0
alpha, eta_converter = 0.0003, 0.95
delta_E = 0.5 * J * (omega_initial**2 - omega_cutoff**2)
alpha_max = min(k / R, current_limit / omega_initial)
ROOT = Path(__file__).resolve().parent

ENERGY_HEADERS = [
    "recovered_energy_J", "winding_loss_J", "friction_loss_J",
    "resistor_loss_J", "converter_loss_J",
]
MODES = {"coast": 0.0, "dynamic": alpha, "regenerative": alpha}


def simulate(current_gain, mode, samples=101):
    if mode not in MODES:
        raise ValueError("Unknown braking mode")
    if not 0 <= current_gain <= alpha_max:
        raise ValueError("Current gain exceeds model constraints")
    if mode == "coast":
        current_gain = 0.0

    def rhs(t, y):
        omega = y[0]
        current = current_gain * omega
        voltage = max(0.0, k - R * current_gain) * omega
        terminal_power = voltage * current
        return [
            -(b * omega + k * current) / J,
            eta_converter * terminal_power if mode == "regenerative" else 0.0,
            R * current**2,
            b * omega**2,
            terminal_power if mode == "dynamic" else 0.0,
            (1 - eta_converter) * terminal_power if mode == "regenerative" else 0.0,
        ]

    def reach_cutoff(t, y):
        return y[0] - omega_cutoff

    reach_cutoff.terminal = True
    reach_cutoff.direction = -1
    coast_time = J / b * np.log(omega_initial / omega_cutoff)
    sol = solve_ivp(
        rhs, (0, 2 * coast_time), [omega_initial, 0, 0, 0, 0, 0],
        events=reach_cutoff, rtol=1e-10, atol=1e-12, dense_output=True,
    )
    if not sol.success or len(sol.t_events[0]) != 1:
        raise RuntimeError("Cutoff event was not reached")
    duration = sol.t_events[0][0]
    t = np.linspace(0, duration, samples)
    y = sol.sol(t)
    kinetic_energy = 0.5 * J * y[0]**2
    np.testing.assert_allclose(y[0, -1], omega_cutoff, rtol=1e-8)
    np.testing.assert_allclose(kinetic_energy + y[1:].sum(axis=0), 0.5 * J * omega_initial**2, rtol=1e-8)
    np.testing.assert_allclose(duration, J / (b + k * current_gain) * np.log(omega_initial / omega_cutoff), rtol=1e-8)
    return t, y


def write_csv(path, header, rows):
    with (ROOT / path).open("w", newline="") as file:
        writer = csv.writer(file)
        writer.writerow(header)
        writer.writerows(rows)


if __name__ == "__main__":
    results = []
    for mode, gain in MODES.items():
        t, y = simulate(gain, mode)
        results.append((mode, t[-1], *y[1:, -1], 100 * y[1, -1] / delta_E))
        current = gain * y[0]
        voltage = max(0.0, k - R * gain) * y[0]
        write_csv(
            mode + ".csv",
            ["mode", "time_s", "omega_rad_s", "kinetic_energy_J", *ENERGY_HEADERS,
             "generator_current_A", "terminal_voltage_V", "terminal_power_W"],
            zip([mode] * len(t), t, y[0], 0.5 * J * y[0]**2, *y[1:], current, voltage, voltage * current),
        )
    write_csv("results.csv", ["mode", "duration_s", *ENERGY_HEADERS, "recovery_percent"], results)
    sweep_rows = []
    for gain in np.linspace(0, alpha_max, 121):
        t, y = simulate(gain, "regenerative")
        sweep_rows.append((gain, gain * omega_initial, t[-1], 100 * y[1, -1] / delta_E))
    write_csv("sweep.csv", ["current_gain_A_s_per_rad", "initial_current_A", "duration_s", "recovery_percent"], sweep_rows)
    alpha_opt = min(alpha_max, (k / R) / (1 + np.sqrt(1 + k**2 / (R * b))))
    eta_opt = 100 * eta_converter * alpha_opt * (k - R * alpha_opt) / (b + k * alpha_opt)
    print(f"J={J:.8g} kg*m^2, b={b:.8g} N*m*s/rad, delta_E={delta_E:.8g} J")
    for row in results:
        print(row)
    print(f"Analytical optimum: alpha={alpha_opt:.9g} A*s/rad, recovery={eta_opt:.8f}%")
