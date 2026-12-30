"""Train the small congestion predictor used by web/predictor.js.

    pip install jax jaxlib numpy
    python3 ml/train.py                      # simulated traces only
    python3 ml/train.py --reports reports    # add your own cast reports

Writes web/model.js and tests/model_vectors.json. Scores printed for simulated traces
show that the model learned the simulator, not that it works on a real network.
"""
import argparse
import csv
import glob
import json
import pathlib

import jax
import jax.numpy as jnp
import numpy as np

WINDOW, AHEAD, FEATURES, D, HEADS, HIDDEN = 16, 3, 4, 16, 2, 32
ROOT = pathlib.Path(__file__).resolve().parent.parent


def simulate(rng, seconds=90):
    """One trace of (available/target, rtt_ms, loss_pct) with drifting link capacity."""
    base_rtt = rng.uniform(5, 80)
    capacity, goal, speed, queue = 1.5, 1.5, 0.3, 0.0
    rows = []
    for _ in range(seconds):
        event = rng.random()
        if event < 0.03:    # gradual fade, such as walking away from the router
            goal, speed = rng.uniform(0.1, 0.6), rng.uniform(0.07, 0.2)
        elif event < 0.04:  # sudden drop, which nothing can foresee
            goal, speed = rng.uniform(0.1, 0.5), 2.0
        elif event < 0.09:  # recovery
            goal, speed = rng.uniform(1.0, 2.0), rng.uniform(0.2, 0.8)
        capacity += np.clip(goal - capacity, -speed, speed)
        queue = max(0.0, min(5.0, queue + (1.0 - capacity) * 0.6)) if capacity < 1.1 else queue * 0.4
        rtt = base_rtt + queue * 70 + abs(rng.normal(0, 6))
        loss = max(0.0, (queue - 2.0) * 4 + rng.normal(0, 0.6)) + (rng.random() < 0.02) * rng.uniform(1, 8)
        rows.append((max(0.05, capacity + rng.normal(0, 0.08)), rtt, loss))
    return np.array(rows)


def windows(trace):
    """Features match web/predictor.js. Label: trouble within the next AHEAD seconds."""
    available, rtt, loss = trace.T
    x = np.stack([np.minimum(available, 2), np.minimum(rtt, 1000) / 200, np.minimum(loss, 50) / 10,
                  np.clip(np.diff(rtt, prepend=rtt[0]) / 50, -2, 2)], axis=1)
    floor = np.minimum.accumulate(rtt)
    bad = (loss > 5) | (rtt > floor * 2 + 100) | (available < 0.6)
    for i in range(WINDOW, len(trace) - AHEAD):
        yield x[i - WINDOW:i], float(bad[i:i + AHEAD].any()), bool(bad[i - 1])


def from_report(path):
    rows = []
    with open(path, newline="") as f:
        for r in csv.DictReader(f):
            if r.get("availableMbps") and r.get("targetMbps"):
                available, target = float(r["availableMbps"]), float(r["targetMbps"])
                sent = float(r["mbps"]) if r.get("mbps") else None
                # Same rule as appLimited() in web/predictor.js.
                idle = sent is not None and sent < 0.5 * target and sent < 0.7 * available
                rows.append((1.5 if idle else available / target,
                             float(r["rttMs"] or 0), float(r["lossPct"] or 0)))
    return np.array(rows).reshape(-1, 3)


def dataset(traces):
    samples = [s for t in traces for s in windows(t)]
    x, y, already = zip(*samples)
    return np.array(x, np.float32), np.array(y, np.float32), np.array(already)


def init(key):
    keys = iter(jax.random.split(key, 16))
    w = lambda i, o, s=1.0: jax.random.normal(next(keys), (i, o)) * s / np.sqrt(i)
    return {"w_in": w(FEATURES, D), "b_in": jnp.zeros(D), "pos": w(WINDOW, D, 0.2),
            "w_q": w(D, D), "w_k": w(D, D), "w_v": w(D, D), "w_o": w(D, D),
            "w_1": w(D, HIDDEN), "b_1": jnp.zeros(HIDDEN), "w_2": w(HIDDEN, D), "b_2": jnp.zeros(D),
            "w_out": w(D, 1), "b_out": jnp.zeros(1)}


def norm(x):
    return (x - x.mean(-1, keepdims=True)) / jnp.sqrt(x.var(-1, keepdims=True) + 1e-5)


def logits(p, x):
    h = x @ p["w_in"] + p["b_in"] + p["pos"]
    n = norm(h)
    split = lambda a: a.reshape(*a.shape[:-1], HEADS, D // HEADS).swapaxes(-2, -3)
    q, k, v = (split(n @ p[name]) for name in ("w_q", "w_k", "w_v"))
    attention = jax.nn.softmax(q @ k.swapaxes(-1, -2) / np.sqrt(D // HEADS))
    h = h + (attention @ v).swapaxes(-2, -3).reshape(h.shape) @ p["w_o"]
    h = h + jax.nn.relu(norm(h) @ p["w_1"] + p["b_1"]) @ p["w_2"] + p["b_2"]
    return (norm(h)[..., -1, :] @ p["w_out"] + p["b_out"])[..., 0]


def loss_fn(p, x, y):
    z = logits(p, x)
    return jnp.mean(jnp.maximum(z, 0) - z * y + jnp.log1p(jnp.exp(-jnp.abs(z))))


@jax.jit
def step(p, m, v, t, x, y):
    grads = jax.grad(loss_fn)(p, x, y)
    m = jax.tree.map(lambda a, g: 0.9 * a + 0.1 * g, m, grads)
    v = jax.tree.map(lambda a, g: 0.999 * a + 0.001 * g * g, v, grads)
    p = jax.tree.map(lambda w, a, b: w - 0.004 * (a / (1 - 0.9 ** t)) / (jnp.sqrt(b / (1 - 0.999 ** t)) + 1e-8), p, m, v)
    return p, m, v


def auc(score, label):
    ranks = np.empty(len(score))
    ranks[np.argsort(score, kind="stable")] = np.arange(1, len(score) + 1)
    positives = label.sum()
    return (ranks[label == 1].sum() - positives * (positives + 1) / 2) / (positives * (len(score) - positives))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--reports", help="folder of cast reports to learn from as well")
    parser.add_argument("--steps", type=int, default=3000)
    args = parser.parse_args()
    rng = np.random.default_rng(7)
    traces = [simulate(rng) for _ in range(1500)]
    real = [from_report(f) for f in glob.glob(f"{args.reports}/*.csv")] if args.reports else []
    real = [t for t in real if len(t) > WINDOW + AHEAD]
    if args.reports:
        print(f"Using {len(real)} report(s), {sum(map(len, real))} seconds")
    x, y, _ = dataset(traces + real * 20)
    test_x, test_y, already = dataset([simulate(rng) for _ in range(300)])

    p = init(jax.random.PRNGKey(0))
    m = jax.tree.map(jnp.zeros_like, p)
    v = jax.tree.map(jnp.zeros_like, p)
    for t in range(1, args.steps + 1):
        pick = rng.integers(0, len(x), 256)
        p, m, v = step(p, m, v, t, x[pick], y[pick])

    # The honest test is warning of trouble that has not started yet.
    quiet = ~already
    score = np.array(jax.nn.sigmoid(logits(p, test_x[quiet])))
    label = test_y[quiet]
    latest = test_x[quiet][:, -1]
    trend = test_x[quiet][:, -1, 1] - test_x[quiet][:, -4, 1] - latest[:, 0]
    print(f"Simulated, onset only: transformer AUC {auc(score, label):.3f}, "
          f"simple trend rule AUC {auc(trend, label):.3f}")
    hit = score > 0.7
    print(f"At threshold 0.7: precision {label[hit].mean() if hit.any() else 0:.2f}, recall {hit[label == 1].mean():.2f}")

    weights = {k: np.round(np.array(a, np.float64), 6).tolist() for k, a in p.items()}
    weights["heads"] = HEADS
    (ROOT / "web/model.js").write_text(
        "// Generated by ml/train.py. Trained on simulated traces unless reports were given.\n"
        "(function (root) {\n  const model = " + json.dumps(weights, separators=(",", ":")) + ";\n"
        "  if (typeof module !== 'undefined') module.exports = model;\n"
        "  else root.MiraModel = model;\n})(this);\n")
    rounded = {k: jnp.array(a, jnp.float32) for k, a in weights.items() if k != "heads"}
    inputs = test_x[:: len(test_x) // 6][:6]
    (ROOT / "tests/model_vectors.json").write_text(json.dumps(
        {"inputs": inputs.tolist(), "outputs": np.array(jax.nn.sigmoid(logits(rounded, inputs))).tolist()},
        separators=(",", ":")))


if __name__ == "__main__":
    main()
