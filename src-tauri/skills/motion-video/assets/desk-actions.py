# desk-actions.py - performs an action script on the live desktop, one step at a
# time, and logs each step with its wall-clock time (called by run-actions.mjs).
#
#   python desk-actions.py actions.json --origin 1920,0 --log video/run-<id>/actions.log [--dry]
#
# --origin is the top-left of the captured area in the pointer's own space; every
# x and y in the script is added to it. The same setup as film-act.py on this PC:
# per-monitor DPI awareness, so the pointer and the capture share one space.
# Moving the pointer into a screen corner stops the run (pyautogui's failsafe).
import argparse
import ctypes
import json
import re
import time

ap = argparse.ArgumentParser()
ap.add_argument("actions")
ap.add_argument("--origin", default="0,0")
ap.add_argument("--log", required=True)
ap.add_argument("--dry", action="store_true", help="log every step, move nothing")
args = ap.parse_args()

try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    pass

import pyautogui as pg  # noqa: E402

pg.FAILSAFE = True
OX, OY = (int(v) for v in args.origin.split(","))
with open(args.actions, encoding="utf8") as f:
    doc = json.load(f)


def log(entry):
    entry["t"] = round(time.time(), 3)
    if args.dry:
        entry["dry"] = True
    with open(args.log, "a", encoding="utf8") as f:
        f.write(json.dumps(entry) + "\n")


def at(x, y):
    return OX + int(x), OY + int(y)


def glide_to(x, y):
    # A visible move before each action, so the viewer can follow the pointer.
    if not args.dry:
        pg.moveTo(x, y, duration=0.35)
        time.sleep(0.1)


for shot in doc["shots"]:
    log({"do": "shot_start", "shot": shot["id"]})
    for step in shot["steps"]:
        op = step["do"]
        if op in ("click", "dclick", "hover"):
            x, y = at(step["x"], step["y"])
            glide_to(x, y)
            if op == "click" and not args.dry:
                pg.click()
            elif op == "dclick" and not args.dry:
                pg.doubleClick()
            # The step's own camera choice rides along for take-track.mjs.
            log({"shot": shot["id"], "do": op, "x": step["x"], "y": step["y"], **({"zoom": step["zoom"]} if "zoom" in step else {})})
        elif op == "drag":
            x1, y1 = at(step["x1"], step["y1"])
            x2, y2 = at(step["x2"], step["y2"])
            glide_to(x1, y1)
            if not args.dry:
                pg.dragTo(x2, y2, duration=0.8, button="left")
            log({"shot": shot["id"], "do": "drag", "x1": step["x1"], "y1": step["y1"], "x2": step["x2"], "y2": step["y2"]})
        elif op == "scroll":
            x, y = at(step["x"], step["y"])
            glide_to(x, y)
            if not args.dry:
                pg.scroll(step["n"])
            log({"shot": shot["id"], "do": "scroll", "x": step["x"], "y": step["y"], "n": step["n"]})
        elif op == "type":
            start = time.time()
            if not args.dry:
                pg.write(step["text"], interval=0.07)
            log({"shot": shot["id"], "do": "type", "text": step["text"], "start": round(start, 3), "end": round(time.time(), 3)})
        elif op == "key":
            if not args.dry:
                pg.hotkey(*[k for k in re.split(r"[+ ]+", step["keys"].lower()) if k])
                time.sleep(0.05)
            log({"shot": shot["id"], "do": "key", "k": step["keys"]})
        elif op == "wait":
            if not args.dry:
                time.sleep(float(step["s"]))
            log({"shot": shot["id"], "do": "wait", "s": float(step["s"])})
        else:
            raise SystemExit(f"unknown step {op}")
    log({"do": "shot_end", "shot": shot["id"]})
print(f"desk-actions: {sum(len(s['steps']) for s in doc['shots'])} step(s) {'logged (dry)' if args.dry else 'performed'}")
