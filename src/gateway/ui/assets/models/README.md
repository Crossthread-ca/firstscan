# 3D models for the plant view

The equipment in the 3D view of the pump station. Each file is optional: without it the view
draws that piece from simple shapes instead.

| File | What it is | What the view expects and does |
| --- | --- | --- |
| `vessel.glb` | The surge drum V-100 | Upright. Made 3.2 m tall and stood on the skid. The straight barrel between the two heads becomes see-through, with the liquid inside. |
| `valve.glb` | The inlet shutdown valve SDV-100 | The pipe runs along x, a flange at each end, the actuator on top. Sized so that its bore matches the inlet pipe. Glows red while shut. |
| `pump.glb` | The transfer pumps P-101A/B | Pump end at +x with the suction nozzle pointing that way, discharge nozzle pointing up. Made 1.9 m long. Used twice. |
| `skid.glb` | The steel base | Flat. Stretched to the size of the station. The grating on top is drawn by the view. |
| `support.glb` | The pipe supports | Upright, with the pipe running along z through the U-bolt at the top. Stretched to the height of each pipe. Used three times. |

The view measures each model's shape to find where the pipes meet it: the two flanges of the
valve, the suction and discharge nozzles of the pump. Two things are fixed numbers in
`plant3d.ts` instead, and need a look when a model is replaced: where the vessel's barrel begins
and ends, and where the pipe sits in the support.

## How these were made

Each model was generated from a reference picture (`tools/make_art.py vessel-ref`, `valve-ref`,
`pump-ref`, `skid-ref`, `support-ref`; the pictures land in `art/raw/`), reduced to 10,000 to
30,000 triangles, and then made lighter for the web with `tools/shrink_glb.mjs`, which shrinks
the pictures inside the file to 512 or 1024 pixels.

Keep them light: the files are fetched when someone opens the 3D view, about 6 MB in all.
