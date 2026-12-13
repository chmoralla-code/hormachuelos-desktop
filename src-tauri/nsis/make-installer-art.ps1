# Draws the branded NSIS installer art for HORMACHUELOS.
#
# Usage (from anywhere):
#   powershell -ExecutionPolicy Bypass -File make-installer-art.ps1
#
# Output, next to this script:
#   header.bmp   150x57  - header of every installer page   (24-bit BMP, NSIS-safe)
#   sidebar.bmp  164x314 - Welcome + Finish pages           (24-bit BMP, NSIS-safe)
#   preview-header.png / preview-sidebar.png - quick eyeball copies (not used by the build)
#
# Palette matches the website: deep navy -> azure, with the white "H" monogram
# from the app icon. Re-run this after changing the colors below.

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$outDir = $PSScriptRoot

# -- Brand palette -------------------------------------------------------------
$navy  = [System.Drawing.Color]::FromArgb(6, 38, 79)      # #06264F  deep navy
$azure = [System.Drawing.Color]::FromArgb(14, 95, 203)    # #0E5FCB  azure
$glow  = [System.Drawing.Color]::FromArgb(234, 245, 255)  # #EAF5FF  sky light
$soft  = [System.Drawing.Color]::FromArgb(169, 203, 255)  # #A9CBFF  soft blue

# -- Small helpers -------------------------------------------------------------

function New-Canvas([int]$w, [int]$h) {
  $bmp = [System.Drawing.Bitmap]::new($w, $h, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $rect = [System.Drawing.Rectangle]::new(0, 0, $w, $h)
  $brush = [System.Drawing.Drawing2D.LinearGradientBrush]::new($rect, $navy, $azure, 68.0)
  $g.FillRectangle($brush, $rect)
  $brush.Dispose()
  return @{ Bitmap = $bmp; Graphics = $g }
}

function New-RoundedPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $p = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function Measure-Tracked($g, [string]$text, $font, [single]$tracking) {
  $sf = [System.Drawing.StringFormat]::GenericTypographic
  $w = 0.0
  foreach ($ch in $text.ToCharArray()) { $w += $g.MeasureString([string]$ch, $font, 1000, $sf).Width }
  if ($text.Length -gt 1) { $w += $tracking * ($text.Length - 1) }
  return $w
}

function Draw-TrackedCentered($g, [string]$text, $font, $brush, [single]$cx, [single]$y, [single]$tracking) {
  $sf = [System.Drawing.StringFormat]::GenericTypographic
  $x = $cx - (Measure-Tracked $g $text $font $tracking) / 2
  foreach ($ch in $text.ToCharArray()) {
    $g.DrawString([string]$ch, $font, $brush, $x, $y, $sf)
    $x += $g.MeasureString([string]$ch, $font, 1000, $sf).Width + $tracking
  }
}

function Draw-Monogram($g, [single]$cx, [single]$cy, [single]$size) {
  $bar = [single][Math]::Round($size * 0.24)
  $left = $cx - $size / 2
  $top = $cy - $size / 2
  $g.FillRectangle([System.Drawing.Brushes]::White, $left, $top, $bar, $size)
  $g.FillRectangle([System.Drawing.Brushes]::White, $left + $size - $bar, $top, $bar, $size)
  $g.FillRectangle([System.Drawing.Brushes]::White, $left, $cy - $bar / 2, $size, $bar)
}

# A soft horizontal light band, like the site's horizon. Peak alpha at the middle.
function Draw-Horizon($g, [single]$y, [single]$w, [int]$peakAlpha) {
  for ($i = 0; $i -lt 22; $i++) {
    $a = [int][Math]::Round($peakAlpha * [Math]::Sin([Math]::PI * ($i + 0.5) / 22))
    if ($a -le 0) { continue }
    $pen = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb($a, 234, 245, 255), 1)
    $g.DrawLine($pen, 0, $y + $i, $w, $y + $i)
    $pen.Dispose()
  }
}

# -- Sidebar 164 x 314 ---------------------------------------------------------
$c = New-Canvas 164 314
$g = $c.Graphics

# Logo tile: rounded square echoing the app icon, with the white H inside.
$tile = New-RoundedPath 54 84 56 56 14
$tileFill = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(20, 255, 255, 255))
$g.FillPath($tileFill, $tile)
$tilePen = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(70, 234, 245, 255), 1)
$g.DrawPath($tilePen, $tile)
Draw-Monogram $g 82 112 28
$tileFill.Dispose(); $tilePen.Dispose(); $tile.Dispose()

# Horizon light across the middle.
Draw-Horizon $g 168 164 120

$wordmarkFont = [System.Drawing.Font]::new("Segoe UI", 13, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
Draw-TrackedCentered $g "HORMACHUELOS" $wordmarkFont ([System.Drawing.Brushes]::White) 82 186 2.0

$tagFont = [System.Drawing.Font]::new("Segoe UI", 7, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
Draw-TrackedCentered $g "MAKE ANYTHING. JUST ASK." $tagFont ([System.Drawing.SolidBrush]::new($soft)) 82 208 1.2

$footFont = [System.Drawing.Font]::new("Segoe UI", 6.5, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
Draw-TrackedCentered $g "hormachuelos.vercel.app" $footFont ([System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(150, 169, 203, 255))) 82 292 0.2

$g.Dispose()
$c.Bitmap.Save((Join-Path $outDir "sidebar.bmp"), [System.Drawing.Imaging.ImageFormat]::Bmp)
$c.Bitmap.Save((Join-Path $outDir "preview-sidebar.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$c.Bitmap.Dispose()

# -- Header 150 x 57 -----------------------------------------------------------
$c = New-Canvas 150 57
$g = $c.Graphics

# Thin light hairline near the bottom edge.
$hair = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(46, 234, 245, 255), 1)
$g.DrawLine($hair, 0, 55, 150, 55)
$hair.Dispose()

$headFont = [System.Drawing.Font]::new("Segoe UI", 11.5, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
Draw-TrackedCentered $g "HORMACHUELOS" $headFont ([System.Drawing.Brushes]::White) 75 22 1.6

$g.Dispose()
$c.Bitmap.Save((Join-Path $outDir "header.bmp"), [System.Drawing.Imaging.ImageFormat]::Bmp)
$c.Bitmap.Save((Join-Path $outDir "preview-header.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$c.Bitmap.Dispose()

Write-Host "Wrote header.bmp, sidebar.bmp and PNG previews to $outDir"
