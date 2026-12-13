# Markdown files -> one Word document (.docx), with real headings, lists and tables.
# Needs nothing installed: no Word, no Python, no Node. Windows PowerShell 5.1 or later.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File md-to-docx.ps1 -Out plan.docx a.md b.md
#   powershell -NoProfile -ExecutionPolicy Bypass -File md-to-docx.ps1 -Out plan.docx docs-folder
#
# Each source starts on a new page, in the order given; a folder means its .md files by name.
# This file stays plain ASCII: Windows PowerShell 5.1 reads a script without a byte-order mark as ANSI.
param(
    [Parameter(Mandatory = $true)][string]$Out,
    [Parameter(Mandatory = $true, ValueFromRemainingArguments = $true)][string[]]$Source
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

function Esc([string]$text) {
    [System.Security.SecurityElement]::Escape(($text -replace '[\x00-\x08\x0B\x0C\x0E-\x1F]', ''))
}

function Run([string]$text, [bool]$bold, [bool]$italic, [bool]$code) {
    if ($text.Length -eq 0) { return '' }
    $look = ''
    if ($code) { $look += '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>' }
    if ($bold) { $look += '<w:b/>' }
    if ($italic) { $look += '<w:i/>' }
    if ($look) { $look = "<w:rPr>$look</w:rPr>" }
    '<w:r>' + $look + '<w:t xml:space="preserve">' + (Esc $text) + '</w:t></w:r>'
}

# `code`, **bold**, __bold__, *italic* and [text](address) inside a line.
$inline = [regex]'(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\([^)\s]+\))'

function Runs([string]$text, [bool]$bold) {
    $made = New-Object System.Text.StringBuilder
    $at = 0
    foreach ($hit in $inline.Matches($text)) {
        if ($hit.Index -gt $at) { [void]$made.Append((Run ($text.Substring($at, $hit.Index - $at)) $bold $false $false)) }
        $part = $hit.Value
        if ($part[0] -eq '`') {
            [void]$made.Append((Run ($part.Substring(1, $part.Length - 2)) $bold $false $true))
        } elseif ($part.StartsWith('**') -or $part.StartsWith('__')) {
            [void]$made.Append((Run ($part.Substring(2, $part.Length - 4)) $true $false $false))
        } elseif ($part[0] -eq '*') {
            [void]$made.Append((Run ($part.Substring(1, $part.Length - 2)) $bold $true $false))
        } else {
            $link = [regex]::Match($part, '^\[(.+)\]\((.+)\)$')
            [void]$made.Append((Run ($link.Groups[1].Value + ' (' + $link.Groups[2].Value + ')') $bold $false $false))
        }
        $at = $hit.Index + $hit.Length
    }
    if ($at -lt $text.Length) { [void]$made.Append((Run ($text.Substring($at)) $bold $false $false)) }
    $made.ToString()
}

# One paragraph. $shape is the inside of w:pPr, already in the order Word wants.
function Para([string]$runs, [string]$shape) {
    if ($shape) { $shape = "<w:pPr>$shape</w:pPr>" }
    "<w:p>$shape$runs</w:p>"
}

function Cells([string]$line) {
    $inside = $line.Trim()
    if ($inside.StartsWith('|')) { $inside = $inside.Substring(1) }
    if ($inside.EndsWith('|') -and -not $inside.EndsWith('\|')) { $inside = $inside.Substring(0, $inside.Length - 1) }
    , @([regex]::Split($inside, '(?<!\\)\|') | ForEach-Object { $_.Trim().Replace('\|', '|') })
}

$number = [regex]'^[\p{Sc}+\-]?\s?\d[\d.,]*\s?%?$'

# A table: the first row is the heading row and repeats on every page.
# Word refuses a table whose settings are out of order, so the order here is fixed:
# tblW, tblBorders, tblCellMar inside tblPr; then tblGrid; then the rows.
function Table($rows) {
    $columns = ($rows | ForEach-Object { $_.Count } | Measure-Object -Maximum).Maximum
    $made = New-Object System.Text.StringBuilder
    [void]$made.Append('<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>')
    foreach ($edge in 'top', 'left', 'bottom', 'right', 'insideH', 'insideV') {
        [void]$made.Append("<w:$edge w:val=`"single`" w:sz=`"4`" w:space=`"0`" w:color=`"BFBFBF`"/>")
    }
    [void]$made.Append('</w:tblBorders><w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>')
    $width = [int](9000 / $columns)
    for ($c = 0; $c -lt $columns; $c++) { [void]$made.Append("<w:gridCol w:w=`"$width`"/>") }
    [void]$made.Append('</w:tblGrid>')
    for ($r = 0; $r -lt $rows.Count; $r++) {
        $head = $r -eq 0
        [void]$made.Append('<w:tr>')
        if ($head) { [void]$made.Append('<w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>') } else { [void]$made.Append('<w:trPr><w:cantSplit/></w:trPr>') }
        for ($c = 0; $c -lt $columns; $c++) {
            $text = ''
            if ($c -lt $rows[$r].Count) { $text = $rows[$r][$c] }
            $shape = '<w:spacing w:after="0"/>'
            if (-not $head -and $number.IsMatch($text)) { $shape += '<w:jc w:val="right"/>' }
            [void]$made.Append('<w:tc>')
            if ($head) { [void]$made.Append('<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="EDEDED"/></w:tcPr>') }
            [void]$made.Append((Para (Runs $text $head) $shape))
            [void]$made.Append('</w:tc>')
        }
        [void]$made.Append('</w:tr>')
    }
    [void]$made.Append('</w:tbl>')
    $made.ToString()
}

# The files to read, in order.
$files = @()
foreach ($one in $Source) {
    $path = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($one)
    if (Test-Path -LiteralPath $path -PathType Container) {
        $files += @(Get-ChildItem -LiteralPath $path -Filter *.md -File | Sort-Object Name | ForEach-Object { $_.FullName })
    } elseif (Test-Path -LiteralPath $path -PathType Leaf) {
        $files += $path
    } else {
        throw "There is no file or folder at $path"
    }
}
if ($files.Count -eq 0) { throw 'No Markdown (.md) files were found in what was given.' }

$body = New-Object System.Text.StringBuilder
$paragraphs = 0; $tables = 0; $tableRows = 0
$bullet = [string][char]0x2022
$first = $true
foreach ($file in $files) {
    $lines = [System.IO.File]::ReadAllLines($file, [System.Text.Encoding]::UTF8)
    if (-not $first) { [void]$body.Append('<w:p><w:r><w:br w:type="page"/></w:r></w:p>') }
    $first = $false
    $i = 0
    while ($i -lt $lines.Count) {
        $line = $lines[$i]
        $trimmed = $line.Trim()
        if ($trimmed.Length -eq 0) { $i++; continue }
        # A fenced block: kept as written, in a fixed-width face.
        if ($trimmed.StartsWith('```')) {
            $i++
            while ($i -lt $lines.Count -and -not $lines[$i].Trim().StartsWith('```')) {
                [void]$body.Append((Para (Run $lines[$i] $false $false $true) '<w:pStyle w:val="Code"/>'))
                $paragraphs++; $i++
            }
            $i++; continue
        }
        $heading = [regex]::Match($line, '^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$')
        if ($heading.Success) {
            $level = [Math]::Min($heading.Groups[1].Value.Length, 4)
            [void]$body.Append((Para (Runs $heading.Groups[2].Value $false) "<w:pStyle w:val=`"Heading$level`"/>"))
            $paragraphs++; $i++; continue
        }
        if ($trimmed.StartsWith('|')) {
            $rows = New-Object System.Collections.ArrayList
            while ($i -lt $lines.Count -and $lines[$i].Trim().StartsWith('|')) {
                # The |---|---| line under the heading row is not a row.
                if ($lines[$i] -notmatch '^[\s|:\-]+$') { [void]$rows.Add((Cells $lines[$i])) }
                $i++
            }
            if ($rows.Count -gt 0) {
                [void]$body.Append((Table $rows))
                [void]$body.Append('<w:p/>')
                $tables++; $tableRows += $rows.Count - 1
            }
            continue
        }
        if ($trimmed -match '^(-{3,}|\*{3,}|_{3,})$') { $i++; continue }
        $item = [regex]::Match($line, '^(\s*)([-*+]|\d+[.)])\s+(.*)$')
        if ($item.Success) {
            $depth = [int]([Math]::Floor($item.Groups[1].Value.Replace("`t", '  ').Length / 2)) + 1
            $mark = $item.Groups[2].Value
            if ($mark.Length -eq 1) { $mark = $bullet }
            $left = 360 * $depth
            $runs = (Run ($mark + "`t") $false $false $false).Replace("`t</w:t>", '</w:t><w:tab/>') + (Runs $item.Groups[3].Value $false)
            [void]$body.Append((Para $runs "<w:spacing w:after=`"40`"/><w:ind w:left=`"$left`" w:hanging=`"360`"/>"))
            $paragraphs++; $i++; continue
        }
        if ($trimmed.StartsWith('>')) {
            [void]$body.Append((Para (Runs ($trimmed.TrimStart('>').Trim()) $false) '<w:pStyle w:val="Quote"/>'))
            $paragraphs++; $i++; continue
        }
        # Plain lines up to the next blank line or block are one paragraph.
        $text = $trimmed
        $i++
        while ($i -lt $lines.Count) {
            $next = $lines[$i].Trim()
            if ($next.Length -eq 0 -or $next.StartsWith('#') -or $next.StartsWith('|') -or $next.StartsWith('```') -or $next.StartsWith('>') -or $lines[$i] -match '^\s*([-*+]|\d+[.)])\s+') { break }
            $text += ' ' + $next
            $i++
        }
        [void]$body.Append((Para (Runs $text $false) ''))
        $paragraphs++
    }
}

$w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
$head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
$document = "$head<w:document $w><w:body>" + $body.ToString() +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>'

function HeadingStyle([int]$level, [int]$size) {
    "<w:style w:type=`"paragraph`" w:styleId=`"Heading$level`"><w:name w:val=`"heading $level`"/><w:basedOn w:val=`"Normal`"/><w:next w:val=`"Normal`"/><w:qFormat/>" +
    "<w:pPr><w:keepNext/><w:spacing w:before=`"240`" w:after=`"100`"/><w:outlineLvl w:val=`"$($level - 1)`"/></w:pPr><w:rPr><w:b/><w:sz w:val=`"$size`"/><w:szCs w:val=`"$size`"/></w:rPr></w:style>"
}
$styles = "$head<w:styles $w><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=`"Calibri`" w:hAnsi=`"Calibri`" w:cs=`"Calibri`"/><w:sz w:val=`"21`"/><w:szCs w:val=`"21`"/></w:rPr></w:rPrDefault>" +
    '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    (HeadingStyle 1 34) + (HeadingStyle 2 28) + (HeadingStyle 3 24) + (HeadingStyle 4 22) +
    '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F4F4F4"/><w:spacing w:after="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="480"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>' +
    '</w:styles>'

$types = "$head<Types xmlns=`"http://schemas.openxmlformats.org/package/2006/content-types`"><Default Extension=`"rels`" ContentType=`"application/vnd.openxmlformats-package.relationships+xml`"/><Default Extension=`"xml`" ContentType=`"application/xml`"/>" +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
$rels = "$head<Relationships xmlns=`"http://schemas.openxmlformats.org/package/2006/relationships`"><Relationship Id=`"rId1`" Type=`"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument`" Target=`"word/document.xml`"/></Relationships>"
$docRels = "$head<Relationships xmlns=`"http://schemas.openxmlformats.org/package/2006/relationships`"><Relationship Id=`"rId1`" Type=`"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles`" Target=`"styles.xml`"/></Relationships>"

$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out)
if (-not $target.ToLower().EndsWith('.docx')) { $target += '.docx' }
try {
    if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force }
    $zip = [System.IO.Compression.ZipFile]::Open($target, 'Create')
} catch {
    throw "Could not write $target - it is probably open in Word. Ask the user to close it, or write to another name. ($($_.Exception.Message))"
}
try {
    $plain = New-Object System.Text.UTF8Encoding $false
    foreach ($part in @(
            @('[Content_Types].xml', $types), @('_rels/.rels', $rels),
            @('word/document.xml', $document), @('word/styles.xml', $styles), @('word/_rels/document.xml.rels', $docRels))) {
        $writer = New-Object System.IO.StreamWriter($zip.CreateEntry($part[0]).Open(), $plain)
        $writer.Write($part[1])
        $writer.Dispose()
    }
} finally {
    $zip.Dispose()
}
"written: $target - $($files.Count) file(s), $paragraphs paragraphs, $tables tables, $tableRows table rows"
