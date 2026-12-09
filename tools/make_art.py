#!/usr/bin/env python3
"""Pictures for the gateway sign-in page and the documentation, made with Gemini.

    GEMINI_API_KEY=... python tools/make_art.py [name ...]

Needs the google-genai package. Raw PNGs go to art/raw/ (not kept in the
repository); the web-ready JPEGs are written where the pages use them.
Without names it makes everything that does not exist yet.
"""
import os
import subprocess
import sys
from pathlib import Path

from google import genai
from google.genai import types

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "art" / "raw"
RAW.mkdir(parents=True, exist_ok=True)
MODEL = os.environ.get("GEMINI_IMAGE_MODEL", "gemini-nano-banana-2.1")

LOOK = ("Realistic industrial photography, crisp detail, natural colour, clean and well maintained equipment, "
        "no people. Absolutely no text, letters, numbers, labels, signs, logos or watermarks anywhere in the picture.")

STUDIO = ("The whole object is seen from a three-quarter view, slightly from above, fully inside the frame with space "
          "around it, on a plain pure white seamless background, soft even studio light, soft shadow under it. "
          "No floor texture, no other objects. ")

JOBS = {
    # name: (aspect, width of the JPEG, where it goes, prompt)
    "station-dusk": ("16:9", 1920, "src/gateway/ui/assets/station-dusk.jpg",
        "A compact pump station at an onshore oil field at dusk. In the middle one vertical stainless steel surge drum "
        "about three metres tall with a sight glass and a level transmitter. Beside it two identical blue centrifugal "
        "transfer pumps with grey electric motors mounted on a steel skid, joined by clean grey pipework with flanges "
        "and yellow-handled valves, one larger shutdown valve with an actuator on the inlet line. A small grey control "
        "cabinet stands at the side. Gravel ground, a low fence, open flat land behind, a deep blue evening sky with a "
        "warm orange band at the horizon, the station lit by a few warm work lights. Seen from slightly above at an "
        "angle, wide shot with the station filling the right two thirds and calm dark sky on the left. " + LOOK),
    # reference picture for a 3D model of the transfer pump (turned into a model with an image-to-3D service)
    "pump-ref": ("1:1", 1024, "art/raw/pump-ref.jpg",
        "Product photograph of one single industrial end-suction centrifugal pump coupled to an electric motor, both "
        "mounted on one steel baseplate. The pump casing is painted deep blue with a round flanged suction opening at "
        "the front end and a flanged discharge nozzle pointing straight up. A yellow coupling guard sits between pump "
        "and motor. The motor is a grey finned electric motor with a terminal box on top and a fan cowl at the back. "
        "The whole unit is seen from a three-quarter view, slightly from above, fully inside the frame with space "
        "around it, on a plain pure white seamless background, soft even studio light, soft shadow under it. "
        "No pipes attached, no floor texture, no other objects. " + LOOK),
    # reference pictures for the other models of the 3D view, made the same way
    "vessel-ref": ("1:1", 1024, "art/raw/vessel-ref.jpg",
        "Product photograph of one single vertical cylindrical steel pressure vessel, an oil field surge drum, about "
        "three metres tall and a little over one metre across, tall and slender. A plain smooth cylindrical shell with "
        "a rounded dished head at the top and at the bottom, standing on four short straight steel legs with small "
        "square base plates. Painted light grey with a satin finish, visible circular weld seams, two small lifting "
        "lugs on the top head and one round bolted manway cover low on the side. No pipes attached, no nozzles, no "
        "ladders, no platforms, no insulation. " + STUDIO + LOOK),
    "valve-ref": ("1:1", 1024, "art/raw/valve-ref.jpg",
        "Product photograph of one single industrial emergency shutdown valve. A flanged steel ball valve with a long "
        "straight body lying horizontally, with one large round bolted flange at the left end and one at the right "
        "end, the pipe openings facing left and right. Mounted upright on top of the valve, on a short bracket, a "
        "pneumatic cylinder actuator with a small position indicator box. The valve body is painted deep blue, the "
        "actuator light grey. No pipes attached. " + STUDIO + LOOK),
    "skid-ref": ("1:1", 1024, "art/raw/skid-ref.jpg",
        "Product photograph of one single empty rectangular steel equipment skid base. A flat welded frame of heavy "
        "steel I-beams around the edge with cross beams, the whole top covered with flat steel bar grating panels. "
        "It is twice as long as it is wide and very low, only ankle height. Painted dark grey. A lifting eye on the "
        "outer side face of the frame near each corner. The top is completely flat and empty: nothing stands on it "
        "and nothing sticks up above the deck. " + STUDIO + LOOK),
    "support-ref": ("1:1", 1024, "art/raw/support-ref.jpg",
        "Product photograph of one single steel pipe support stand. A square steel base plate with four anchor bolts "
        "on a low square concrete footing, one straight vertical steel H-beam post about two metres tall, and at the "
        "very top a short horizontal steel saddle plate with a U-bolt for holding a pipe. Painted dark grey, the "
        "concrete light grey. Tall and slender. No pipe in it. " + STUDIO + LOOK),
}


def make(name: str) -> str:
    aspect, width, out_rel, prompt = JOBS[name]
    raw = RAW / f"{name}.png"
    if not raw.exists() or os.environ.get("REDO"):
        client = genai.Client(api_key=os.environ["GEMINI_API_KEY"])
        cfg = types.GenerateContentConfig(response_modalities=["IMAGE"], image_config=types.ImageConfig(aspect_ratio=aspect))
        for attempt in range(3):
            try:
                resp = client.models.generate_content(model=MODEL, contents=[prompt], config=cfg)
                parts = [p for p in resp.candidates[0].content.parts if p.inline_data]
                if parts:
                    raw.write_bytes(parts[0].inline_data.data)
                    break
            except Exception as e:  # retry transient errors
                print(name, "attempt", attempt, "failed:", e, flush=True)
        else:
            return f"{name}: FAILED"
    out = ROOT / out_rel
    out.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "72", "--resampleWidth", str(width), str(raw), "--out", str(out)],
                   check=True, capture_output=True)
    return f"{name}: {out.stat().st_size // 1024} KB -> {out_rel}"


if __name__ == "__main__":
    if "GEMINI_API_KEY" not in os.environ:
        sys.exit("Set GEMINI_API_KEY first.")
    for n in sys.argv[1:] or list(JOBS):
        print(make(n), flush=True)
