---
name: image-editing
description: Edit photos - remove the background, white-background product photos for Shopee/Lazada, crop, resize, brighten, sharpen, upscale blurry photos, add a logo or text, blur faces, collages, convert and shrink.
---

# Image editing (photos that already exist)

This skill edits pictures the user already has. To make a new picture, or to
change what is in one ("put it on a beach", "remove the person behind"), use
`generate_image` - see AI edits below. Related: `video-export-thumbnails` for
video covers, `product-showcase-video` to turn product photos into a video,
`visual-qa` to check the result.

## Before editing

1. Look at the source with `view_image`, and read its size:
   `ffprobe -v error -show_entries stream=width,height,pix_fmt -of default=nw=1 in.jpg`
2. Never overwrite the original. Write to a new name (`in-edit.jpg`) and keep
   intermediate files in an `edit/` folder.
3. Work in the picture's own folder with relative file names - on Windows a
   path like `C:\...` inside a filter breaks at the colon.
4. `ffmpeg` does the everyday edits. If it is missing, ask before installing:
   Windows `winget install Gyan.FFmpeg`, macOS `brew install ffmpeg`, Linux
   `sudo apt install ffmpeg` - then open a new terminal.

## Everyday edits with ffmpeg (all tested on ffmpeg 8.1)

Add `-v error -y -update 1` (quiet, overwrite your own outputs, one picture -
without `-update 1` ffmpeg warns about an "image sequence pattern"), and
`-map_metadata -1` so no camera details or location go along with the picture.

**Resize** to 1080 wide, height to match: `ffmpeg -i in.jpg -vf "scale=1080:-1" out.jpg`
Never make a picture bigger this way - it only gets blurrier. To enlarge, see Upscale.

**Crop to a square** from the middle: `ffmpeg -i in.jpg -vf "crop='min(iw,ih)':'min(iw,ih)'" out.jpg`
Any box: `crop=w:h:x:y` (x and y are the top-left corner).

**Product photo on a white square** (Shopee and Lazada main photos are square;
1000x1000 is a safe size; the product fills about 90%):
`ffmpeg -i in.jpg -vf "scale=900:900:force_original_aspect_ratio=decrease,pad=1000:1000:(ow-iw)/2:(oh-ih)/2:color=white" out.jpg`
With a cut-out from Remove the background (keeps its clean edge):
`ffmpeg -f lavfi -i color=white:s=1000x1000 -i cut.png -filter_complex "[1:v]scale=900:900:force_original_aspect_ratio=decrease[p];[0:v][p]overlay=(W-w)/2:(H-h)/2" -frames:v 1 out.jpg`
Any other color: `color=0xF4E9DA`.

**Brighten a dark photo**, a little more color: `-vf "eq=brightness=0.05:contrast=1.08:saturation=1.12"`
Small steps (brightness 0.03-0.08, contrast 1.05-1.15) - too much looks fake.
A look or LUT works on pictures too: see `color-grading`.

**Sharpen** a slightly soft photo: `-vf "unsharp=5:5:0.8"`

**Rotate / flip**: `transpose=1` turns 90° clockwise, `transpose=2` counter-clockwise,
`hflip` mirrors. A phone photo that comes out sideways needs one of these.

**Logo or watermark** (bottom right, 85% opacity). Make the logo about 18% of
the picture's width - 350 for a 1920-wide photo:
`ffmpeg -i in.jpg -i logo.png -filter_complex "[1:v]scale=350:-1,format=rgba,colorchannelmixer=aa=0.85[l];[0:v][l]overlay=W-w-W*0.04:H-h-H*0.04" out.jpg`
The logo should be a PNG with a transparent background.

**Text on the picture** (Windows font path escaped like this):
`ffmpeg -i in.jpg -vf "drawtext=fontfile='C\:/Windows/Fonts/arialbd.ttf':expansion=none:text='SALE 50% OFF':fontsize=h*0.08:fontcolor=white:borderw=5:bordercolor=black:x=(w-tw)/2:y=h*0.08" out.jpg`
Keep `expansion=none`: without it a `%` stops the text from showing, with no
error. `view_image` the result - drawtext can fail and still save the picture.
For a designed poster or ad, build it as a page (`web-design`) and screenshot
it instead.

**Blur a face, plate or name** (the box `w:h:x:y` you want hidden):
`ffmpeg -i in.jpg -filter_complex "[0:v]crop=300:300:400:200,boxblur=25[b];[0:v][b]overlay=400:200" out.jpg`

**Border** 20 px white: `-vf "pad=iw+40:ih+40:20:20:color=white"`

**Collage**, four pictures in a 2x2 grid (each made the same size first):
`ffmpeg -i a.jpg -i b.jpg -i c.jpg -i d.jpg -filter_complex "[0:v]scale=600:600:force_original_aspect_ratio=increase,crop=600:600[a];[1:v]scale=600:600:force_original_aspect_ratio=increase,crop=600:600[b];[2:v]scale=600:600:force_original_aspect_ratio=increase,crop=600:600[c];[3:v]scale=600:600:force_original_aspect_ratio=increase,crop=600:600[d];[a][b][c][d]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0" out.jpg`
Side by side (before / after): `[0:v][1:v]hstack` - both the same height first.

**Convert and shrink**:
- JPG: `-q:v 3` (2 = best, 5 = smaller). Photos go in JPG.
- WebP for websites: `ffmpeg -i in.jpg -c:v libwebp -quality 80 out.webp`
- PNG keeps transparency and sharp edges - logos, cut-outs, screenshots.
- Under a size limit: lower the JPG quality one step at a time, then the size
  (`scale=1600:-1`), and check the file size after each try.

**A whole folder** at once, keeping the originals:
Windows (PowerShell): `New-Item -ItemType Directory -Force out | Out-Null; Get-ChildItem *.jpg | ForEach-Object { ffmpeg -v error -y -i $_.Name -vf "scale=1080:-1" "out/$($_.Name)" }`
macOS / Linux: `mkdir -p out; for f in *.jpg; do ffmpeg -v error -y -i "$f" -vf "scale=1080:-1" "out/$f"; done`

## Remove the background (rembg)

A cut-out with a clean, transparent edge, done on the user's own computer.

Install once - ask first; it downloads Python and a model of 170 MB to 1 GB
on first use. rembg needs Python 3.11-3.13, and `uv` brings the right one:
`uv tool install "rembg[cpu,cli]" --python 3.13`
If `uv` is missing: Windows `winget install astral-sh.uv`, macOS `brew install uv`,
Linux `curl -LsSf https://astral.sh/uv/install.sh | sh`. Open a new terminal after.

**Always choose the model with `-m`.** rembg's default (`bria-rmbg`) is free
for non-commercial use only, and a seller's photos are commercial.
- `birefnet-general` - cleanest edges, use it for products and food (927 MB;
  a big 4K photo takes about half a minute on the processor)
- `isnet-general-use` - about 3 times quicker (170 MB), softer edges; it can
  leave see-through spots inside the product, so check it
- `birefnet-portrait` - people and hair

`rembg i -m birefnet-general -dc in.jpg cut.png`
A whole folder: `rembg p -m birefnet-general -dc photos cutouts` (writes a PNG
of the same name for each photo).
Save cut-outs as PNG - JPG has no transparency. `-dc` removes a colored rim
left by the old background. Then put the cut-out on white or a color (see
Product photo on a white square). Models are kept in `.rembg/models` in the
user's home folder - delete a model folder there to free the space.

Check the edge on a loud color, where leftovers show:
`ffmpeg -f lavfi -i color=magenta:s=1200x1200 -i cut.png -filter_complex "[1:v]scale=1100:1100:force_original_aspect_ratio=decrease[p];[0:v][p]overlay=(W-w)/2:(H-h)/2" -frames:v 1 check.png`
then `view_image` it. Hair, glass and see-through plastic are the hard parts.

## Upscale a small or blurry photo (Real-ESRGAN)

Makes a picture 4x bigger with real detail, on the user's own computer.

Get it once - ask first; about 45 MB. From
https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0 download
`realesrgan-ncnn-vulkan-20220424-windows.zip` (or `-macos.zip`, `-ubuntu.zip`)
and unzip it into a new folder of its own outside the project, such as
`tools/realesrgan` - the zip has no folder inside, its files spill out. On
macOS and Linux run `chmod +x realesrgan-ncnn-vulkan` in that folder; if macOS
blocks it, `xattr -dr com.apple.quarantine .` there.

Call it by its full path from the picture's folder - it finds its `models`
folder next to itself:
- Photos: `<tools>/realesrgan-ncnn-vulkan -i in.jpg -o big.png -n realesrgan-x4plus -s 4`
- Drawings, anime, flat logos: `-n realesrgan-x4plus-anime -s 4`
- A whole folder: `-i small -o big` (folders instead of files).
- Always pass `-n`: without it, it uses a model made for anime video.
- 2x: upscale 4x, then halve with ffmpeg `-vf "scale=iw/2:-1:flags=lanczos"`.
  **Never pass `-s 2` or `-s 3` with these two models** - the picture comes out
  scrambled in tiles, with no error.

It runs on the graphics card (Vulkan - nearly every computer from the last
years has it); a 240-pixel photo takes seconds on a laptop. If it runs out of
memory, add `-t 128`. Upscaling cannot recover text or faces it cannot see:
check that small print did not turn into scribbles and faces did not turn
waxy. If they did, keep the original size.

## AI edits (generate_image with the picture)

For changes no filter can make - a new background scene, removing a person
or object, a different color or season - call `generate_image` with `image`
set to the picture and a `prompt` that names only the change, e.g.
"put the bottle on a marble kitchen counter in soft morning light, keep the
bottle and its label exactly the same".

In a product photo for selling, the product itself must stay true: buyers
must get what they see. Compare the result with the original - label text,
logo, color, shape and size. If the AI changed the product, cut the real
product out with rembg and place it on the new background instead.

## Rules

- Do not remove someone else's watermark or logo from their photo, or edit a
  photo to fake a receipt, ID or document.
- One edit chain from the original where you can - every extra JPG save loses
  a little quality. Keep a PNG between steps.
- Keep the original's shape unless asked (no stretching: always
  `force_original_aspect_ratio` or `-1` for one side).

## Before you say it is done

`view_image` the result - and the original next to it (`hstack`) when you
changed colors or used AI - and check: nothing stretched or cut off by
mistake, edges clean, colors natural, text readable, the product unchanged.
Then `ffprobe` the size and check the file size against what the user or the
site needs.
