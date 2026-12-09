# 3D models for the plant view

`pump.glb` is the pump in the 3D view of the pump station, used for both pumps. It was generated
with Meshy (image to 3D) from `art/raw/pump-ref.png`, a reference picture made by
`tools/make_art.py pump-ref`. It was then remeshed in Meshy to 30,000 triangles, and its textures
were shrunk to 1K JPEG with `tools/shrink_glb.mjs`.

To use another model, replace the file. The view expects the pump end of the model at +x with the
suction nozzle pointing that way, and the discharge nozzle pointing up. It scales the model to
1.9 m long, stands it on its base, and lays the pipes to the two nozzles, which it finds from the
shape. Without the file the view falls back to built-in shapes.

Keep it light: the file is fetched when someone opens the 3D view. A few tens of thousands of
triangles and 1K textures are plenty at this size on screen.
