//! Score v1 (`docs/spec.md` section 9) in Rust, operation for operation as the verifier computes it
//! (`verifier/src/score/score.ts`). The program does not compute scores on chain: it stores leaves the verifier
//! anchors. This copy exists so anyone can recompute a posted leaf from its inputs in Rust, and so the shared vectors
//! (`verifier/test/score-vectors.json`) pin both implementations.
//!
//! ```text
//! LB(s, n) = one-sided 95% Wilson lower bound (z = 1.645) on (s + 8, n + 10)
//! R = min(LB(organic_ok, organic_n), LB(canary_ok, canary_n))
//! V = min(LB(canary_pass, canary_n), LB(usage_ok, all_n))
//! L = min(1, median_p90_ttft(model) / p90_ttft(provider))
//! T = min(1, p50_tps(provider) / median_p50_tps(model))
//! r = clamp((R - 0.80) / 0.19, 0, 1);  v = clamp((V - 0.90) / 0.09, 0, 1)
//! score_bps = round(10000 * G * max(r,.01)^0.4 * max(v,.01)^0.4 * max(L,.01)^0.1 * max(T,.01)^0.1)
//! ```

pub const WILSON_Z: f64 = 1.645;
pub const PRIOR_SUCCESSES: f64 = 8.0;
pub const PRIOR_TRIALS: f64 = 10.0;
pub const R_FLOOR: f64 = 0.8;
pub const R_SPAN: f64 = 0.19;
pub const V_FLOOR: f64 = 0.9;
pub const V_SPAN: f64 = 0.09;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Gate {
    Ok,
    Probation,
    Fault,
}

impl Gate {
    pub fn value(self) -> f64 {
        match self {
            Gate::Ok => 1.0,
            Gate::Probation => 0.5,
            Gate::Fault => 0.0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rate {
    pub ok: f64,
    pub n: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ScoreInputs {
    pub organic: Rate,
    pub canary_ok: f64,
    pub canary_pass: f64,
    pub canary_n: f64,
    pub usage: Rate,
    pub p90_ttft_ms: Option<f64>,
    pub model_median_p90_ttft_ms: Option<f64>,
    pub p50_tps: Option<f64>,
    pub model_median_p50_tps: Option<f64>,
    pub gate: Gate,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ScoreComponents {
    pub big_r: f64,
    pub big_v: f64,
    pub l: f64,
    pub t: f64,
    pub r: f64,
    pub v: f64,
    pub g: f64,
    pub score_bps: u16,
}

pub fn wilson_lower(successes: f64, trials: f64) -> f64 {
    let s = successes + PRIOR_SUCCESSES;
    let n = trials + PRIOR_TRIALS;
    let p = s / n;
    let z = WILSON_Z;
    let z2 = z * z;
    (p + z2 / (2.0 * n) - z * ((p * (1.0 - p)) / n + z2 / (4.0 * n * n)).sqrt()) / (1.0 + z2 / n)
}

pub fn clamp01(x: f64) -> f64 {
    x.clamp(0.0, 1.0)
}

pub fn latency_ratio(p90: Option<f64>, model_median: Option<f64>) -> f64 {
    match (p90, model_median) {
        (Some(p), Some(m)) if p > 0.0 => (m / p).min(1.0),
        _ => 1.0,
    }
}

pub fn throughput_ratio(p50: Option<f64>, model_median: Option<f64>) -> f64 {
    match (p50, model_median) {
        (Some(p), Some(m)) if m > 0.0 => (p / m).min(1.0),
        _ => 1.0,
    }
}

/// JavaScript's `Math.round` for the non-negative values used here (half rounds up).
fn round_half_up(x: f64) -> f64 {
    (x + 0.5).floor()
}

pub fn score_from_components(big_r: f64, big_v: f64, l: f64, t: f64, g: f64) -> ScoreComponents {
    let r = clamp01((big_r - R_FLOOR) / R_SPAN);
    let v = clamp01((big_v - V_FLOOR) / V_SPAN);
    let f = |x: f64, e: f64| x.max(0.01).powf(e);
    let score_bps = round_half_up(10_000.0 * g * f(r, 0.4) * f(v, 0.4) * f(l, 0.1) * f(t, 0.1)) as u16;
    ScoreComponents { big_r, big_v, l, t, r, v, g, score_bps }
}

pub fn compute_score(i: &ScoreInputs) -> ScoreComponents {
    let big_r = wilson_lower(i.organic.ok, i.organic.n).min(wilson_lower(i.canary_ok, i.canary_n));
    let big_v = wilson_lower(i.canary_pass, i.canary_n).min(wilson_lower(i.usage.ok, i.usage.n));
    let l = latency_ratio(i.p90_ttft_ms, i.model_median_p90_ttft_ms);
    let t = throughput_ratio(i.p50_tps, i.model_median_p50_tps);
    score_from_components(big_r, big_v, l, t, i.gate.value())
}

/// A component in basis points, as the score leaf stores it.
pub fn to_bps(x: f64) -> u16 {
    round_half_up(clamp01(x) * 10_000.0) as u16
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_data_lower_bound_is_the_prior() {
        assert!((wilson_lower(0.0, 0.0) - 0.541).abs() < 5e-4);
    }
}
