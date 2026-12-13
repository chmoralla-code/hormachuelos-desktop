Add-Type -AssemblyName System.Drawing

function New-IconBitmap {
    param([int]$Size)
    $bitmap = New-Object System.Drawing.Bitmap($Size, $Size)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.Clear([System.Drawing.Color]::Transparent)
    $brush = New-Object System.Drawing.Drawing2D.GraphicsPath
    $radius = [int]($Size * 0.22)
    $brush.AddArc(0, 0, 2 * $radius, 2 * $radius, 180, 90)
    $brush.AddArc($Size - 2 * $radius, 0, 2 * $radius, $radius * 2, 270, 90)
    $brush.AddArc($Size - 2 * $radius, $Size - 2 * $radius, 2 * $radius, $radius, 0, 90)
    $brush.AddArc(0, $Size - 2 * $radius, 2 * $radius, $radius, 90, 90)
    $brush.CloseFigure()
    $graphics.FillPath([System.Drawing.Brushes]::Black, $brush)
    $font = New-Object System.Drawing.Font("Segoe UI", [float]($Size * 0.5), [System.Drawing.FontStyle]::Bold)
    $format = New-Object System.Drawing.StringFormat
    $format.Alignment = [System.Drawing.StringAlignment]::Center
    $format.LineAlignment = [System.Drawing.StringAlignment]::Center
    $graphics.DrawString("H", $font, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF(0, 0, $Size, $Size)), $format)
    $graphics.Dispose()
    return $bitmap
}

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$icons = Join-Path $root "src-tauri\icons"
New-Item -ItemType Directory -Force $icons | Out-Null

foreach ($size in @(32, 128, 256)) {
    $bitmap = New-IconBitmap -Size $size
    $name = "${size}x${size}.png"
    if ($size -eq 128) {
        $name = "128x128.png"
    }
    $bitmap.Save((Join-Path $icons $name), [System.Drawing.Imaging.ImageFormat]::Png)
    if ($size -eq 128) {
        $bitmap.Save((Join-Path $icons "128x128@2x.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    }
    if ($size -eq 32) {
        $bitmap.Save((Join-Path $icons "32x32.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    }
    if ($size -eq 256) {
        $bitmap.Save((Join-Path $icons "icon.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    }
}

$big = New-IconBitmap -Size 256
$big.Save((Join-Path $icons "icon.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$icon = [System.Drawing.Icon]::FromHandle($big.GetHicon())
$stream = [System.IO.File]::Create((Join-Path $icons "icon.ico"))
$icon.Save($stream)
$stream.Dispose()
$icon.Dispose()
Write-Host "icons written"
