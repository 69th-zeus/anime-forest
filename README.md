# The Forgotten Knight — anime forest look-dev and renderer

three.js r187 (WebGPU + TSL). A 1280×720 live viewport to tweak the look, plus a real frame-by-frame export through ffmpeg.

## Run

```powershell
npm install
npm run assets      # downloads the CC0 Poly Haven sources (~470 MB) and builds public/assets/ph/*.glb
npx vite            # http://localhost:5180
```

The knight, sword, shield, log and mushroom GLBs in `public/assets/` come from the 2.5D Animation project (`D:\ML\2.5D Animation\public\assets`). Copy them again if `public/assets` is wiped.

Needs ffmpeg on PATH for exports. On a laptop, make sure Chrome uses the discrete GPU (Windows Settings → Display → Graphics → Chrome → High performance).

## Use

- **Viewport**: FREE CAMERA (orbit with the mouse) or SHOT CAMERA (plays the shot timeline). PLAY / scrub bar at the bottom.
  It only re-renders when something changes. While you drag or play it renders at reduced size (*Viewport → resolution while dragging / playing*), then snaps back to a sharp 720p frame. The shadow map is reused while orbiting. None of this affects exports.
  The HUD shows the GPU the browser is using. If it says `intel` on a laptop with a discrete GPU, set your browser to *High performance* in Windows Settings → System → Display → Graphics, then restart the browser.
- **Assets**: `npm run assets` builds the GLBs. The photoscanned props and the background tree twigs are mesh-simplified there (meshoptimizer); a flat cel ramp hides the lost detail.
- **Right panel**: Light (presets *Summer noon* / *Golden hour*, sun angles, colours, cel ramp, dapples, wind), Post (glow, god rays, depth of field, ink, grade), Sky, Foliage, Grass, Ground, Dressing, Knight (pose sliders), Particles, Shots (camera keys), Export, Presets.
- **Presets**: *Save look* downloads every slider and the camera keys as JSON (also kept in localStorage); *Load look* restores it.
- **Export**: pick 1080p / 1440p / 4K, fps, supersample (2 = render at twice the size, lanczos downscale), format (H.264, H.265 10-bit, ProRes 4444, PNG sequence), start/end. *Render video* steps the render clock frame by frame and streams raw frames into ffmpeg. *Render still* saves a PNG at the playhead. Files land in `renders/`.

Every moving thing reads one render clock (`uTime`), so frame N is identical in the preview and the export, and every pixel-sized effect scales with output height, so 4K matches the 720p preview.

Credits: `CREDITS.md`.
