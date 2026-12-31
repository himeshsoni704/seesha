"""Summarise cast reports and point out likely problems.

    python3 tools/analyze.py reports
"""
import csv
import pathlib
import statistics
import sys


def numbers(rows, key):
    return [float(r[key]) for r in rows if r.get(key) not in (None, "")]


def middle(values):
    return statistics.median(values) if values else None


def high(values):
    return sorted(values)[int(0.95 * (len(values) - 1))] if values else None


def analyse(rows):
    """Return (summary dict, list of problems) for one report."""
    problems = []
    target_fps = middle(numbers(rows, "targetFps")) or 30
    target_height = middle(numbers(rows, "targetHeight"))
    heights = numbers(rows, "height")
    share = lambda test: sum(map(test, rows)) / len(rows)
    low = sum(h < 0.9 * target_height for h in heights) / len(heights) if heights and target_height else 0
    summary = {
        "seconds": len(rows), "fps": middle(numbers(rows, "fps")), "lowest height": min(heights, default=None),
        "Mbps": middle(numbers(rows, "mbps")), "RTT ms (95%)": high(numbers(rows, "rttMs")),
        "loss % (95%)": high(numbers(rows, "lossPct")), "encode ms": middle(numbers(rows, "encodeMs")),
        "decode ms": middle(numbers(rows, "decodeMs")), "buffer ms": middle(numbers(rows, "bufferMs")),
    }
    if len(rows) < 15:
        problems.append("Very short run. Record at least two minutes.")
    content = [r.get("content") for r in rows]
    if content.count("static") > len(content) / 2:
        problems.append("Mostly a still screen, so low fps and bitrate are expected. Test with moving video.")
    if low > 0.1:
        early = sum(h < 0.9 * target_height for h in heights[:10])
        where = "mainly at the start (slow ramp-up)" if early >= 0.6 * low * len(heights) else "during the run"
        problems.append(f"Picture below the requested height {low:.0%} of the time, {where}.")
    cpu = share(lambda r: r.get("limitation") == "cpu")
    encode = summary["encode ms"]
    if cpu > 0.1 or (encode and encode > 800 / target_fps):
        problems.append(f"Desktop encoder is struggling (CPU limited {cpu:.0%}, {encode} ms per frame). "
                        "Try VP8 or a smaller profile.")
    bandwidth = share(lambda r: r.get("limitation") == "bandwidth")
    if bandwidth > 0.2:
        problems.append(f"WebRTC reports a bandwidth limit {bandwidth:.0%} of the time. "
                        "Try 5 GHz Wi-Fi or a smaller profile.")
    if (summary["loss % (95%)"] or 0) > 3:
        problems.append("Packet loss is high. Check the Wi-Fi signal and other traffic.")
    if (summary["RTT ms (95%)"] or 0) > 100:
        problems.append("Network delay spikes. Check Wi-Fi power saving on the phone.")
    if summary["fps"] and summary["fps"] < 0.8 * target_fps and content.count("motion") > len(content) / 2:
        problems.append(f"Frame rate {summary['fps']:g} is well under the {target_fps:g} requested.")
    if (summary["decode ms"] or 0) > 800 / target_fps:
        problems.append("The phone decodes too slowly. Try H.264 or a smaller largest picture.")
    if (summary["buffer ms"] or 0) > 120:
        problems.append("The receive buffer is long, which adds delay. Network jitter is the usual cause.")
    freezes = max(numbers(rows, "freezes"), default=0)
    if freezes:
        problems.append(f"The picture froze {freezes:g} time(s).")
    if not numbers(rows, "rxWidth"):
        problems.append("No statistics arrived from the receiver.")
    return summary, problems


def main(paths):
    files = [f for p in map(pathlib.Path, paths) for f in (sorted(p.glob("*.csv")) if p.is_dir() else [p])]
    if not files:
        sys.exit("No reports found. Cast for a while, press Stop, then run this again.")
    table = []
    for path in files:
        with open(path, newline="") as f:
            rows = list(csv.DictReader(f))
        if not rows:
            continue
        summary, problems = analyse(rows)
        print(f"\n{path.name}")
        print("  " + " · ".join(f"{k} {v:g}" for k, v in summary.items() if v is not None))
        for problem in problems or ["No obvious problem."]:
            print("  - " + problem)
        setting = path.stem.split("_", 2)[-1]
        table.append((setting, *(summary[k] for k in ("fps", "lowest height", "Mbps", "RTT ms (95%)")),
                      len(problems)))
    if len(table) > 1:
        print(f"\n{'setting':44} {'fps':>5} {'height':>6} {'Mbps':>6} {'RTT95':>6} {'issues':>6}")
        for setting, *values in table:
            print(f"{setting:44} " + " ".join(
                f"{'-' if v is None else format(v, 'g'):>{w}}" for v, w in zip(values, (5, 6, 6, 6, 6))))


if __name__ == "__main__":
    main(sys.argv[1:] or ["reports"])
