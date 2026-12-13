//! PowerPoint (.pptx) and Excel (.xlsx) exporters for Chat answers and the
//! side-by-side Document Editor.
//!
//! Built directly on `zip` (already in Cargo.toml) with zero extra crates so
//! installer size stays flat. Produces standard OOXML packages that open
//! cleanly in Microsoft Office, Google Slides/Sheets, LibreOffice, and this
//! app's own `documents::read_document` reader.

use anyhow::Result;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;

const XML_HEAD: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;

// ============================================================================
// PowerPoint (.pptx)
// ============================================================================

/// Standard PowerPoint 16:9 widescreen dimensions in EMUs (13.333 in x 7.5 in).
const SLIDE_W: u64 = 12_192_000;
const SLIDE_H: u64 = 6_858_000;
const MAX_LINES_PER_SLIDE: usize = 9;

#[derive(Debug, Clone)]
struct Slide {
    title: String,
    subtitle: Option<String>,
    is_cover: bool,
    blocks: Vec<SlideBlock>,
}

#[derive(Debug, Clone)]
enum SlideBlock {
    Bullet { text: String, level: u8 },
    Paragraph(String),
    Table(Vec<Vec<String>>),
}

/// Convert Markdown (from a Chat answer or Document Editor) into a widescreen
/// 16:9 PowerPoint presentation (.pptx).
pub fn pptx(markdown: &str) -> Result<Vec<u8>> {
    let slides = parse_slides(markdown);
    build_pptx(&slides)
}

fn parse_slides(markdown: &str) -> Vec<Slide> {
    let lines: Vec<&str> = markdown.lines().collect();
    let mut raw_sections: Vec<(Option<(u8, String)>, Vec<SlideBlock>)> = Vec::new();
    let mut cur_heading: Option<(u8, String)> = None;
    let mut cur_blocks: Vec<SlideBlock> = Vec::new();

    let flush = |sections: &mut Vec<(Option<(u8, String)>, Vec<SlideBlock>)>,
                 heading: &mut Option<(u8, String)>,
                 blocks: &mut Vec<SlideBlock>| {
        if heading.is_some() || !blocks.is_empty() {
            sections.push((heading.take(), std::mem::take(blocks)));
        }
    };

    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();

        // Skip fenced code block markers, keep inner lines as plain paragraphs.
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let fence = if trimmed.starts_with("```") { "```" } else { "~~~" };
            let mut code_lines = Vec::new();
            i += 1;
            while i < lines.len() && !lines[i].trim().starts_with(fence) {
                code_lines.push(lines[i]);
                i += 1;
            }
            if !code_lines.is_empty() {
                cur_blocks.push(SlideBlock::Paragraph(code_lines.join("\n")));
            }
            i += 1;
            continue;
        }

        if trimmed.is_empty() {
            i += 1;
            continue;
        }

        // Horizontal divider starts a new slide.
        if is_divider(trimmed) {
            flush(&mut raw_sections, &mut cur_heading, &mut cur_blocks);
            i += 1;
            continue;
        }

        // Markdown pipe table.
        if is_table_row(line) && lines.get(i + 1).is_some_and(|next| is_separator_row(next)) {
            let mut rows = vec![split_table_cells(line)];
            i += 2;
            while i < lines.len() && is_table_row(lines[i]) {
                rows.push(split_table_cells(lines[i]));
                i += 1;
            }
            cur_blocks.push(SlideBlock::Table(rows));
            continue;
        }

        // Heading (#, ##, ###): starts a new slide.
        if let Some((level, title)) = parse_heading(line) {
            flush(&mut raw_sections, &mut cur_heading, &mut cur_blocks);
            cur_heading = Some((level, strip_inline_md(title)));
            i += 1;
            continue;
        }

        // Bullet or numbered list item.
        if let Some((indent, item_text)) = parse_list_item(line) {
            let level = if indent >= 2 { 1 } else { 0 };
            cur_blocks.push(SlideBlock::Bullet { text: item_text.to_string(), level });
            i += 1;
            continue;
        }

        // Blockquote or plain paragraph.
        let text = trimmed.strip_prefix('>').map(str::trim).unwrap_or(trimmed);
        cur_blocks.push(SlideBlock::Paragraph(text.to_string()));
        i += 1;
    }
    flush(&mut raw_sections, &mut cur_heading, &mut cur_blocks);

    if raw_sections.is_empty() {
        return vec![Slide {
            title: "Presentation".into(),
            subtitle: Some("Created with HORMACHUELOS".into()),
            is_cover: true,
            blocks: Vec::new(),
        }];
    }

    let mut slides: Vec<Slide> = Vec::new();
    for (idx, (heading, blocks)) in raw_sections.into_iter().enumerate() {
        let is_first = idx == 0;
        // First section with `# Title` and only short intro text (no bullets/tables) becomes a cover slide.
        if is_first {
            if let Some((1, title)) = &heading {
                let only_short_paras = blocks.len() <= 2
                    && blocks.iter().all(|b| matches!(b, SlideBlock::Paragraph(p) if p.chars().count() <= 180));
                if only_short_paras {
                    let subtitle = blocks
                        .iter()
                        .filter_map(|b| match b {
                            SlideBlock::Paragraph(p) => Some(strip_inline_md(p)),
                            _ => None,
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    slides.push(Slide {
                        title: title.clone(),
                        subtitle: if subtitle.is_empty() { None } else { Some(subtitle) },
                        is_cover: true,
                        blocks: Vec::new(),
                    });
                    continue;
                }
            }
        }

        let title = heading
            .map(|(_, t)| t)
            .unwrap_or_else(|| if slides.is_empty() { "Presentation".into() } else { format!("Slide {}", slides.len() + 1) });

        // Paginate overflow blocks across continuation slides so text never runs off the bottom.
        if blocks.is_empty() {
            slides.push(Slide { title, subtitle: None, is_cover: is_first && slides.is_empty(), blocks });
            continue;
        }

        let mut chunk: Vec<SlideBlock> = Vec::new();
        let mut weight = 0usize;
        let mut part = 0usize;
        for block in blocks {
            let block_weight = match &block {
                SlideBlock::Table(rows) => (rows.len().min(6) + 2).min(MAX_LINES_PER_SLIDE),
                SlideBlock::Bullet { text, .. } | SlideBlock::Paragraph(text) => {
                    1 + (text.chars().count() / 110).min(3)
                }
            };
            if !chunk.is_empty() && weight + block_weight > MAX_LINES_PER_SLIDE {
                let slide_title = if part == 0 { title.clone() } else { format!("{title} (cont.)") };
                slides.push(Slide { title: slide_title, subtitle: None, is_cover: false, blocks: std::mem::take(&mut chunk) });
                weight = 0;
                part += 1;
            }
            weight += block_weight;
            chunk.push(block);
        }
        if !chunk.is_empty() {
            let slide_title = if part == 0 { title } else { format!("{title} (cont.)") };
            slides.push(Slide { title: slide_title, subtitle: None, is_cover: false, blocks: chunk });
        }
    }

    slides
}

fn build_pptx(slides: &[Slide]) -> Result<Vec<u8>> {
    let mut buf = Cursor::new(Vec::new());
    let mut zip = zip::ZipWriter::new(&mut buf);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    let mut add = |name: &str, content: &str| -> Result<()> {
        zip.start_file(name, opts)?;
        zip.write_all(content.as_bytes())?;
        Ok(())
    };

    // [Content_Types].xml
    let mut ct = String::from(XML_HEAD);
    ct.push_str(r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">"#);
    ct.push_str(r#"<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>"#);
    ct.push_str(r#"<Default Extension="xml" ContentType="application/xml"/>"#);
    ct.push_str(r#"<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>"#);
    ct.push_str(r#"<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>"#);
    ct.push_str(r#"<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>"#);
    ct.push_str(r#"<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>"#);
    for idx in 1..=slides.len() {
        let _ = write!(
            ct,
            r#"<Override PartName="/ppt/slides/slide{idx}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>"#
        );
    }
    ct.push_str("</Types>");
    add("[Content_Types].xml", &ct)?;

    // _rels/.rels
    add(
        "_rels/.rels",
        &format!(
            r#"{XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>"#
        ),
    )?;

    // ppt/presentation.xml + rels
    let mut sld_ids = String::new();
    let mut pres_rels = String::from(XML_HEAD);
    pres_rels.push_str(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#);
    pres_rels.push_str(r#"<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>"#);
    pres_rels.push_str(r#"<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>"#);
    for idx in 1..=slides.len() {
        let rid = idx + 2;
        let sid = 255 + idx;
        let _ = write!(sld_ids, r#"<p:sldId id="{sid}" r:id="rId{rid}"/>"#);
        let _ = write!(
            pres_rels,
            r#"<Relationship Id="rId{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide{idx}.xml"/>"#
        );
    }
    pres_rels.push_str("</Relationships>");

    let pres = format!(
        r#"{XML_HEAD}<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>{sld_ids}</p:sldIdLst><p:sldSz cx="{SLIDE_W}" cy="{SLIDE_H}" type="screen16x9"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>"#
    );
    add("ppt/presentation.xml", &pres)?;
    add("ppt/_rels/presentation.xml.rels", &pres_rels)?;

    // Minimal clean slideMaster, slideLayout, theme
    add(
        "ppt/slideMasters/slideMaster1.xml",
        &format!(
            r#"{XML_HEAD}<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>"#
        ),
    )?;
    add(
        "ppt/slideMasters/_rels/slideMaster1.xml.rels",
        &format!(
            r#"{XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>"#
        ),
    )?;
    add(
        "ppt/slideLayouts/slideLayout1.xml",
        &format!(
            r#"{XML_HEAD}<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld></p:sldLayout>"#
        ),
    )?;
    add(
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
        &format!(
            r#"{XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>"#
        ),
    )?;
    add(
        "ppt/theme/theme1.xml",
        &format!(
            r#"{XML_HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Hormachuelos"><a:themeElements><a:clrScheme name="Hormachuelos"><a:dk1><a:srgbClr val="191A1C"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="334155"/></a:dk2><a:lt2><a:srgbClr val="F6F6F8"/></a:lt2><a:accent1><a:srgbClr val="0F9D76"/></a:accent1><a:accent2><a:srgbClr val="0B8060"/></a:accent2><a:accent3><a:srgbClr val="3B82F6"/></a:accent3><a:accent4><a:srgbClr val="F59E0B"/></a:accent4><a:accent5><a:srgbClr val="6366F1"/></a:accent5><a:accent6><a:srgbClr val="EC4899"/></a:accent6><a:hlink><a:srgbClr val="0F9D76"/></a:hlink><a:folHlink><a:srgbClr val="0B8060"/></a:folHlink></a:clrScheme><a:fontScheme name="Hormachuelos"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Hormachuelos"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>"#
        ),
    )?;

    let slide_rel = format!(
        r#"{XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>"#
    );
    for (idx, slide) in slides.iter().enumerate() {
        let num = idx + 1;
        add(&format!("ppt/slides/slide{num}.xml"), &render_slide_xml(slide, num, slides.len()))?;
        add(&format!("ppt/slides/_rels/slide{num}.xml.rels"), &slide_rel)?;
    }

    zip.finish()?;
    Ok(buf.into_inner())
}

fn render_slide_xml(slide: &Slide, num: usize, total: usize) -> String {
    let mut shapes = String::new();
    let mut next_id = 2u32;

    if slide.is_cover {
        // Soft left emerald accent bar + large centered title + optional subtitle.
        let _ = write!(
            shapes,
            r#"<p:sp><p:nvSpPr><p:cNvPr id="{next_id}" name="AccentBar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="280000" cy="{SLIDE_H}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="0F9D76"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>"#
        );
        next_id += 1;

        let title_runs = pptx_runs(&slide.title, 4000, true, "191A1C");
        let _ = write!(
            shapes,
            r#"<p:sp><p:nvSpPr><p:cNvPr id="{next_id}" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="950000" y="1900000"/><a:ext cx="10300000" cy="1800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" anchor="b"/><a:lstStyle/><a:p><a:pPr algn="l"/>{title_runs}</a:p></p:txBody></p:sp>"#
        );
        next_id += 1;

        if let Some(sub) = &slide.subtitle {
            let sub_runs = pptx_runs(sub, 2000, false, "555B66");
            let _ = write!(
                shapes,
                r#"<p:sp><p:nvSpPr><p:cNvPr id="{next_id}" name="Subtitle"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="950000" y="3850000"/><a:ext cx="10300000" cy="1400000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" anchor="t"/><a:lstStyle/><a:p><a:pPr algn="l"/>{sub_runs}</a:p></p:txBody></p:sp>"#
            );
        }
    } else {
        // Top thin accent strip.
        let _ = write!(
            shapes,
            r#"<p:sp><p:nvSpPr><p:cNvPr id="{next_id}" name="TopBar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{SLIDE_W}" cy="95000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="0F9D76"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>"#
        );
        next_id += 1;

        // Slide Title.
        let title_runs = pptx_runs(&slide.title, 2800, true, "191A1C");
        let _ = write!(
            shapes,
            r#"<p:sp><p:nvSpPr><p:cNvPr id="{next_id}" name="Heading"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="360000"/><a:ext cx="10820400" cy="760000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" anchor="ctr"/><a:lstStyle/><a:p>{title_runs}</a:p></p:txBody></p:sp>"#
        );
        next_id += 1;

        // Subtle rule under heading.
        let _ = write!(
            shapes,
            r#"<p:sp><p:nvSpPr><p:cNvPr id="{next_id}" name="Rule"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="1160000"/><a:ext cx="10820400" cy="18000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="E2E3E7"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>"#
        );
        next_id += 1;

        // Body content: text paragraphs/bullets + optional native table.
        let has_table = slide.blocks.iter().any(|b| matches!(b, SlideBlock::Table(_)));
        let mut text_paras = String::new();
        let mut tables: Vec<&Vec<Vec<String>>> = Vec::new();
        for block in &slide.blocks {
            match block {
                SlideBlock::Bullet { text, level } => {
                    let mar_l = if *level == 0 { 285_750 } else { 571_500 };
                    let runs = pptx_runs(text, 1800, false, "24262B");
                    let _ = write!(
                        text_paras,
                        r#"<a:p><a:pPr marL="{mar_l}" indent="-228600" lvl="{level}"><a:spcBef><a:spcPts val="800"/></a:spcBef><a:buClr><a:srgbClr val="0F9D76"/></a:buClr><a:buChar char="•"/></a:pPr>{runs}</a:p>"#
                    );
                }
                SlideBlock::Paragraph(text) => {
                    let runs = pptx_runs(text, 1800, false, "24262B");
                    let _ = write!(
                        text_paras,
                        r#"<a:p><a:pPr><a:spcBef><a:spcPts val="1000"/></a:spcBef></a:pPr>{runs}</a:p>"#
                    );
                }
                SlideBlock::Table(rows) => tables.push(rows),
            }
        }

        let mut cursor_y = 1_360_000u64;
        if !text_paras.is_empty() {
            let box_h = if has_table { 1_800_000 } else { 4_800_000 };
            let _ = write!(
                shapes,
                r#"<p:sp><p:nvSpPr><p:cNvPr id="{next_id}" name="Body"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="{cursor_y}"/><a:ext cx="10820400" cy="{box_h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" anchor="t"/><a:lstStyle/>{text_paras}</p:txBody></p:sp>"#
            );
            next_id += 1;
            cursor_y += box_h + 180_000;
        }

        if let Some(rows) = tables.first() {
            let tbl_h = (SLIDE_H.saturating_sub(cursor_y + 520_000)).max(1_400_000);
            shapes.push_str(&render_pptx_table(next_id, rows, 685_800, cursor_y, 10_820_400, tbl_h));
            next_id += 1;
        }

        // Slide number footer (bottom right).
        let _ = write!(
            shapes,
            r#"<p:sp><p:nvSpPr><p:cNvPr id="{next_id}" name="Footer"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="10300000" y="6350000"/><a:ext cx="1200000" cy="340000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="r"/><a:r><a:rPr lang="en-US" sz="1100"><a:solidFill><a:srgbClr val="8A8F99"/></a:solidFill></a:rPr><a:t>{num} / {total}</a:t></a:r></a:p></p:txBody></p:sp>"#
        );
    }

    format!(
        r#"{XML_HEAD}<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>{shapes}</p:spTree></p:cSld></p:sld>"#
    )
}

fn render_pptx_table(id: u32, rows: &[Vec<String>], x: u64, y: u64, w: u64, h: u64) -> String {
    let cols = rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
    let col_w = w / cols as u64;
    let row_h = (h / rows.len().max(1) as u64).clamp(320_000, 620_000);

    let mut grid = String::new();
    for _ in 0..cols {
        let _ = write!(grid, r#"<a:gridCol w="{col_w}"/>"#);
    }

    let mut trs = String::new();
    for (r_idx, row) in rows.iter().enumerate() {
        let is_header = r_idx == 0;
        let fill = if is_header {
            "0F9D76"
        } else if r_idx % 2 == 1 {
            "F6F6F8"
        } else {
            "FFFFFF"
        };
        let fg = if is_header { "FFFFFF" } else { "191A1C" };
        let _ = write!(trs, r#"<a:tr h="{row_h}">"#);
        for c_idx in 0..cols {
            let cell_text = row.get(c_idx).map(String::as_str).unwrap_or("");
            let runs = pptx_runs(cell_text, 1300, is_header, fg);
            let _ = write!(
                trs,
                r#"<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>{runs}</a:p></a:txBody><a:tcPr anchor="ctr"><a:solidFill><a:srgbClr val="{fill}"/></a:solidFill></a:tcPr></a:tc>"#
            );
        }
        trs.push_str("</a:tr>");
    }

    format!(
        r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="{id}" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>{grid}</a:tblGrid>{trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>"#
    )
}

/// Convert inline Markdown (`**bold**`, `*italic*`, `` `code` ``, `[label](url)`)
/// into DrawingML `<a:r>` text runs.
fn pptx_runs(text: &str, size: u32, base_bold: bool, color: &str) -> String {
    let spans = parse_inline_spans(text);
    if spans.is_empty() {
        return format!(
            r#"<a:r><a:rPr lang="en-US" sz="{size}"{}><a:solidFill><a:srgbClr val="{color}"/></a:solidFill></a:rPr><a:t></a:t></a:r>"#,
            if base_bold { r#" b="1""# } else { "" }
        );
    }
    let mut out = String::new();
    for span in spans {
        let bold = base_bold || span.bold;
        let b_attr = if bold { r#" b="1""# } else { "" };
        let i_attr = if span.italic { r#" i="1""# } else { "" };
        let _ = write!(
            out,
            r#"<a:r><a:rPr lang="en-US" sz="{size}"{b_attr}{i_attr}><a:solidFill><a:srgbClr val="{color}"/></a:solidFill></a:rPr><a:t>{}</a:t></a:r>"#,
            xml_escape(&span.text)
        );
    }
    out
}

// ============================================================================
// Excel (.xlsx)
// ============================================================================

#[derive(Debug, Clone)]
struct Sheet {
    name: String,
    rows: Vec<Vec<String>>,
}

#[derive(Debug, Clone)]
enum CellValue {
    Formula(String),
    Number { value: f64, style: u32 },
    Text(String),
}

/// Convert Markdown (tables, key-value lists, or structured sections) into a
/// clean, styled Excel workbook (.xlsx) with real numeric/currency cells and
/// formulas.
pub fn xlsx(markdown: &str) -> Result<Vec<u8>> {
    let sheets = parse_sheets(markdown);
    build_xlsx(&sheets)
}

fn parse_sheets(markdown: &str) -> Vec<Sheet> {
    let lines: Vec<&str> = markdown.lines().collect();
    let mut sheets: Vec<Sheet> = Vec::new();
    let mut last_heading: Option<String> = None;

    // 1. Extract every Markdown pipe table into its own named worksheet.
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        if let Some((_, title)) = parse_heading(line) {
            last_heading = Some(strip_inline_md(title));
            i += 1;
            continue;
        }
        if is_table_row(line) && lines.get(i + 1).is_some_and(|next| is_separator_row(next)) {
            let mut rows = vec![split_table_cells(line)];
            i += 2;
            while i < lines.len() && is_table_row(lines[i]) {
                rows.push(split_table_cells(lines[i]));
                i += 1;
            }
            let base = last_heading.take().unwrap_or_else(|| format!("Sheet {}", sheets.len() + 1));
            let name = unique_sheet_name(&base, &sheets);
            sheets.push(Sheet { name, rows });
            continue;
        }
        i += 1;
    }

    if !sheets.is_empty() {
        return sheets;
    }

    // 2. Fallback when there are no pipe tables: parse "Key: Value" lines or sections into a clean 2-column sheet.
    let mut kv_rows: Vec<Vec<String>> = Vec::new();
    let mut fallback_rows: Vec<Vec<String>> = Vec::new();
    let mut section = String::from("Overview");
    for line in &lines {
        let trimmed = line.trim();
        if trimmed.is_empty() || is_divider(trimmed) || trimmed.starts_with("```") {
            continue;
        }
        if let Some((_, title)) = parse_heading(line) {
            section = strip_inline_md(title);
            continue;
        }
        let body = parse_list_item(line).map(|(_, t)| t).unwrap_or(trimmed);
        let clean = strip_inline_md(body);
        if let Some((k, v)) = clean.split_once(':') {
            let (k, v) = (k.trim(), v.trim());
            if !k.is_empty() && !v.is_empty() && k.chars().count() <= 60 {
                kv_rows.push(vec![k.to_string(), v.to_string()]);
            }
        }
        fallback_rows.push(vec![section.clone(), clean]);
    }

    if kv_rows.len() >= 2 && kv_rows.len() * 2 >= fallback_rows.len() {
        let mut rows = vec![vec!["Item".into(), "Value".into()]];
        rows.extend(kv_rows);
        return vec![Sheet { name: "Data".into(), rows }];
    }

    let mut rows = vec![vec!["Section".into(), "Content".into()]];
    if fallback_rows.is_empty() {
        rows.push(vec!["Notes".into(), markdown.trim().to_string()]);
    } else {
        rows.extend(fallback_rows);
    }
    vec![Sheet { name: "Sheet1".into(), rows }]
}

fn unique_sheet_name(raw: &str, existing: &[Sheet]) -> String {
    // Excel forbids : \ / ? * [ ] and caps sheet names at 31 chars.
    let cleaned: String = raw
        .chars()
        .map(|c| if matches!(c, ':' | '\\' | '/' | '?' | '*' | '[' | ']') { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let base: String = if cleaned.is_empty() {
        "Sheet".into()
    } else {
        cleaned.chars().take(31).collect()
    };
    if !existing.iter().any(|s| s.name.eq_ignore_ascii_case(&base)) {
        return base;
    }
    for n in 2..=99 {
        let suffix = format!(" ({n})");
        let stem: String = base.chars().take(31 - suffix.len()).collect();
        let candidate = format!("{stem}{suffix}");
        if !existing.iter().any(|s| s.name.eq_ignore_ascii_case(&candidate)) {
            return candidate;
        }
    }
    format!("Sheet {}", existing.len() + 1)
}

fn is_safe_excel_formula(formula: &str) -> bool {
    let f = formula.trim();
    if f.is_empty() || f.len() > 256 || f.starts_with('=') {
        return false;
    }
    if f.chars().any(|c| c.is_control() || matches!(c, '|' | '[' | ']' | '\\')) {
        return false;
    }
    let lower = f.to_ascii_lowercase();
    if lower.contains("http://") || lower.contains("https://") || lower.contains("file:") || lower.contains("ftp:") {
        return false;
    }
    const ALLOWED_FUNCS: &[&str] = &[
        "SUM", "AVERAGE", "AVG", "MIN", "MAX", "COUNT", "COUNTA", "COUNTBLANK",
        "IF", "IFS", "AND", "OR", "NOT", "ROUND", "ROUNDUP", "ROUNDDOWN", "INT",
        "ABS", "MOD", "SQRT", "POWER", "PRODUCT", "MEDIAN", "MODE", "STDEV", "VAR",
        "SUMIF", "SUMIFS", "COUNTIF", "COUNTIFS", "AVERAGEIF", "AVERAGEIFS", "IFERROR",
        "VLOOKUP", "HLOOKUP", "INDEX", "MATCH", "LEFT", "RIGHT", "MID", "LEN", "TRIM",
        "UPPER", "LOWER", "CONCAT", "CONCATENATE", "TEXT", "TODAY", "NOW", "YEAR",
        "MONTH", "DAY", "PMT", "NPV", "IRR", "FV", "PV",
    ];
    let bytes = f.as_bytes();
    let mut saw_func = false;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_alphabetic() || bytes[i] == b'_' {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'_' | b'.')) {
                i += 1;
            }
            let mut look = i;
            while look < bytes.len() && bytes[look].is_ascii_whitespace() {
                look += 1;
            }
            if look < bytes.len() && bytes[look] == b'(' {
                saw_func = true;
                let name = f[start..i].to_ascii_uppercase();
                if !ALLOWED_FUNCS.contains(&name.as_str()) {
                    return false;
                }
            }
        } else {
            i += 1;
        }
    }
    if saw_func {
        return true;
    }
    f.bytes().any(|b| b.is_ascii_digit())
        && f.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(b, b'_' | b'.' | b'$' | b':' | b'+' | b'-' | b'*' | b'/' | b'^' | b'%' | b'(' | b')' | b' ' | b',')
        })
}

/// Detect real numeric, currency (₱ / PHP / $), percentage, or safe calculation formula cells so
/// spreadsheets work with `=SUM`, sorting, and charts immediately.
fn classify_cell(raw: &str) -> CellValue {
    // Check raw formulas before stripping Markdown so `*` multiplication isn't eaten as italics.
    let raw_trimmed = raw.trim();
    if let Some(formula) = raw_trimmed.strip_prefix('=') {
        let trimmed = formula.trim();
        if is_safe_excel_formula(trimmed) {
            return CellValue::Formula(trimmed.to_string());
        }
    }
    let clean = strip_inline_md(raw).trim().to_string();
    if let Some(formula) = clean.strip_prefix('=') {
        let trimmed = formula.trim();
        if is_safe_excel_formula(trimmed) {
            return CellValue::Formula(trimmed.to_string());
        }
    }
    if let Some(pct) = clean.strip_suffix('%') {
        if let Some(v) = parse_plain_number(pct.trim()) {
            return CellValue::Number { value: v / 100.0, style: 4 }; // 0.0%
        }
    }
    for prefix in ["₱", "PHP ", "Php ", "php "] {
        if let Some(rest) = clean.strip_prefix(prefix) {
            if let Some(v) = parse_plain_number(rest.trim()) {
                return CellValue::Number { value: v, style: 5 }; // ₱#,##0.00
            }
        }
    }
    if let Some(rest) = clean.strip_prefix('$') {
        if let Some(v) = parse_plain_number(rest.trim()) {
            return CellValue::Number { value: v, style: 6 }; // $#,##0.00
        }
    }
    if let Some(v) = parse_plain_number(&clean) {
        let style = if clean.contains('.') { 3 } else { 2 }; // decimal vs integer
        return CellValue::Number { value: v, style };
    }
    CellValue::Text(clean)
}

fn parse_plain_number(s: &str) -> Option<f64> {
    if s.is_empty() || s.len() > 24 {
        return None;
    }
    // Reject dates/phones/IDs like 2026-11-21 or 0917-123-4567 or leading-zero codes like "0012".
    if s.starts_with('0') && s.len() > 1 && !s.starts_with("0.") {
        return None;
    }
    let stripped = s.replace(',', "");
    if !stripped.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'+')) {
        return None;
    }
    stripped.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn build_xlsx(sheets: &[Sheet]) -> Result<Vec<u8>> {
    let mut buf = Cursor::new(Vec::new());
    let mut zip = zip::ZipWriter::new(&mut buf);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    // Shared strings table (deduplicated).
    let mut shared: Vec<String> = Vec::new();
    let mut shared_map: HashMap<String, usize> = HashMap::new();
    let mut intern = |s: String| -> usize {
        if let Some(&idx) = shared_map.get(&s) {
            return idx;
        }
        let idx = shared.len();
        shared.push(s.clone());
        shared_map.insert(s, idx);
        idx
    };

    // Pre-build worksheet XMLs while interning shared strings.
    let mut sheet_xmls: Vec<String> = Vec::with_capacity(sheets.len());
    for sheet in sheets {
        let cols = sheet.rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
        let mut col_widths = vec![10usize; cols];
        for row in &sheet.rows {
            for (c, cell) in row.iter().enumerate() {
                let len = strip_inline_md(cell).chars().count();
                col_widths[c] = col_widths[c].max(len + 4).min(48);
            }
        }

        let mut cols_xml = String::from("<cols>");
        for (idx, w) in col_widths.iter().enumerate() {
            let col_num = idx + 1;
            let _ = write!(cols_xml, r#"<col min="{col_num}" max="{col_num}" width="{w}" customWidth="1"/>"#);
        }
        cols_xml.push_str("</cols>");

        let mut rows_xml = String::new();
        for (r_idx, row) in sheet.rows.iter().enumerate() {
            let row_num = r_idx + 1;
            let is_header = r_idx == 0;
            let _ = write!(rows_xml, r#"<row r="{row_num}">"#);
            for (c_idx, raw_cell) in row.iter().enumerate() {
                let cell_ref = format!("{}{row_num}", col_letters(c_idx));
                if is_header {
                    let s_idx = intern(strip_inline_md(raw_cell).trim().to_string());
                    let _ = write!(rows_xml, r#"<c r="{cell_ref}" t="s" s="1"><v>{s_idx}</v></c>"#);
                } else {
                    match classify_cell(raw_cell) {
                        CellValue::Formula(f) => {
                            let _ = write!(rows_xml, r#"<c r="{cell_ref}" s="3"><f>{}</f></c>"#, xml_escape(&f));
                        }
                        CellValue::Number { value, style } => {
                            let _ = write!(rows_xml, r#"<c r="{cell_ref}" s="{style}"><v>{value}</v></c>"#);
                        }
                        CellValue::Text(t) => {
                            let s_idx = intern(t);
                            let _ = write!(rows_xml, r#"<c r="{cell_ref}" t="s" s="0"><v>{s_idx}</v></c>"#);
                        }
                    }
                }
            }
            rows_xml.push_str("</row>");
        }

        let ws = format!(
            r#"{XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>{cols_xml}<sheetData>{rows_xml}</sheetData></worksheet>"#
        );
        sheet_xmls.push(ws);
    }

    let mut add = |name: &str, content: &str| -> Result<()> {
        zip.start_file(name, opts)?;
        zip.write_all(content.as_bytes())?;
        Ok(())
    };

    // [Content_Types].xml
    let mut ct = String::from(XML_HEAD);
    ct.push_str(r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">"#);
    ct.push_str(r#"<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>"#);
    ct.push_str(r#"<Default Extension="xml" ContentType="application/xml"/>"#);
    ct.push_str(r#"<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>"#);
    ct.push_str(r#"<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>"#);
    ct.push_str(r#"<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>"#);
    for idx in 1..=sheets.len() {
        let _ = write!(
            ct,
            r#"<Override PartName="/xl/worksheets/sheet{idx}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#
        );
    }
    ct.push_str("</Types>");
    add("[Content_Types].xml", &ct)?;

    add(
        "_rels/.rels",
        &format!(
            r#"{XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#
        ),
    )?;

    // xl/workbook.xml + rels
    let mut wb_sheets = String::new();
    let mut wb_rels = String::from(XML_HEAD);
    wb_rels.push_str(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#);
    for (idx, sheet) in sheets.iter().enumerate() {
        let num = idx + 1;
        let _ = write!(
            wb_sheets,
            r#"<sheet name="{}" sheetId="{num}" r:id="rId{num}"/>"#,
            xml_escape(&sheet.name)
        );
        let _ = write!(
            wb_rels,
            r#"<Relationship Id="rId{num}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{num}.xml"/>"#
        );
    }
    let styles_rid = sheets.len() + 1;
    let sst_rid = sheets.len() + 2;
    let _ = write!(
        wb_rels,
        r#"<Relationship Id="rId{styles_rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>"#
    );
    let _ = write!(
        wb_rels,
        r#"<Relationship Id="rId{sst_rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>"#
    );
    wb_rels.push_str("</Relationships>");

    add(
        "xl/workbook.xml",
        &format!(
            r#"{XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>{wb_sheets}</sheets></workbook>"#
        ),
    )?;
    add("xl/_rels/workbook.xml.rels", &wb_rels)?;

    // xl/styles.xml:
    // s="0": default text (wrap)
    // s="1": emerald bold header (white text, #0F9D76 fill)
    // s="2": integer (#,##0)
    // s="3": decimal (#,##0.00)
    // s="4": percent (0.0%)
    // s="5": PHP currency (₱#,##0.00)
    // s="6": USD currency ($#,##0.00)
    let styles = format!(
        r#"{XML_HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;₱&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="&quot;$&quot;#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><color rgb="FF191A1C"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0F9D76"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFE2E3E7"/></left><right style="thin"><color rgb="FFE2E3E7"/></right><top style="thin"><color rgb="FFE2E3E7"/></top><bottom style="thin"><color rgb="FFE2E3E7"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/></cellXfs></styleSheet>"#
    );
    add("xl/styles.xml", &styles)?;

    // xl/sharedStrings.xml
    let mut sst = String::from(XML_HEAD);
    let _ = write!(
        sst,
        r#"<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="{}" uniqueCount="{}">"#,
        shared.len(),
        shared.len()
    );
    for s in &shared {
        let _ = write!(sst, r#"<si><t xml:space="preserve">{}</t></si>"#, xml_escape(s));
    }
    sst.push_str("</sst>");
    add("xl/sharedStrings.xml", &sst)?;

    for (idx, ws) in sheet_xmls.iter().enumerate() {
        add(&format!("xl/worksheets/sheet{}.xml", idx + 1), ws)?;
    }

    zip.finish()?;
    Ok(buf.into_inner())
}

fn col_letters(mut index: usize) -> String {
    let mut chars = Vec::new();
    loop {
        chars.push((b'A' + (index % 26) as u8) as char);
        if index < 26 {
            break;
        }
        index = index / 26 - 1;
    }
    chars.into_iter().rev().collect()
}

// ============================================================================
// Shared Markdown helpers
// ============================================================================

struct InlineSpan {
    text: String,
    bold: bool,
    italic: bool,
}

fn parse_inline_spans(text: &str) -> Vec<InlineSpan> {
    // Strip markdown link URLs first: [label](url) -> label.
    let mut cleaned = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'[' {
            if let Some(close_b) = text[i + 1..].find(']').map(|p| i + 1 + p) {
                if text.as_bytes().get(close_b + 1) == Some(&b'(') {
                    if let Some(close_p) = text[close_b + 2..].find(')').map(|p| close_b + 2 + p) {
                        cleaned.push_str(&text[i + 1..close_b]);
                        i = close_p + 1;
                        continue;
                    }
                }
            }
        }
        let ch = text[i..].chars().next().unwrap();
        cleaned.push(ch);
        i += ch.len_utf8();
    }

    let mut spans = Vec::new();
    let mut cur = String::new();
    let mut bold = false;
    let mut italic = false;
    let mut idx = 0;
    let flush = |spans: &mut Vec<InlineSpan>, cur: &mut String, bold: bool, italic: bool| {
        if !cur.is_empty() {
            spans.push(InlineSpan { text: std::mem::take(cur), bold, italic });
        }
    };
    while idx < cleaned.len() {
        let rest = &cleaned[idx..];
        if rest.starts_with("**") || rest.starts_with("__") {
            flush(&mut spans, &mut cur, bold, italic);
            bold = !bold;
            idx += 2;
            continue;
        }
        if rest.starts_with('*') || rest.starts_with('`') {
            flush(&mut spans, &mut cur, bold, italic);
            if rest.starts_with('*') {
                italic = !italic;
            }
            idx += 1;
            continue;
        }
        let ch = rest.chars().next().unwrap();
        cur.push(ch);
        idx += ch.len_utf8();
    }
    flush(&mut spans, &mut cur, bold, italic);
    spans
}

fn strip_inline_md(text: &str) -> String {
    parse_inline_spans(text).into_iter().map(|s| s.text).collect()
}

fn parse_heading(line: &str) -> Option<(u8, &str)> {
    let trimmed = line.trim_start();
    let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = trimmed[hashes..].strip_prefix(' ')?;
    let title = rest.trim().trim_end_matches('#').trim();
    if title.is_empty() {
        return None;
    }
    Some((hashes as u8, title))
}

fn parse_list_item(line: &str) -> Option<(usize, &str)> {
    let indent = line.bytes().take_while(|&b| b == b' ' || b == b'\t').count();
    let trimmed = &line[indent..];
    for prefix in ["- ", "* ", "+ "] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return Some((indent, rest.trim()));
        }
    }
    let digits = trimmed.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits > 0 {
        let after = &trimmed[digits..];
        if let Some(rest) = after.strip_prefix(". ").or_else(|| after.strip_prefix(") ")) {
            return Some((indent, rest.trim()));
        }
    }
    None
}

fn is_divider(trimmed: &str) -> bool {
    trimmed.len() >= 3
        && (trimmed.bytes().all(|b| b == b'-' || b == b' ') && trimmed.contains("---")
            || trimmed.bytes().all(|b| b == b'*' || b == b' ') && trimmed.contains("***"))
}

fn is_table_row(line: &str) -> bool {
    let t = line.trim();
    t.contains('|') && t.len() >= 3
}

fn is_separator_row(line: &str) -> bool {
    let t = line.trim().trim_matches('|');
    !t.is_empty()
        && t.split('|').all(|cell| {
            let c = cell.trim();
            !c.is_empty() && c.bytes().all(|b| matches!(b, b'-' | b':' | b' ')) && c.contains('-')
        })
}

fn split_table_cells(line: &str) -> Vec<String> {
    let t = line.trim();
    let inner = t.strip_prefix('|').unwrap_or(t);
    let inner = inner.strip_suffix('|').unwrap_or(inner);
    inner.split('|').map(|c| c.trim().to_string()).collect()
}

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if (c as u32) < 0x20 && !matches!(c, '\t' | '\n' | '\r') => {}
            c => out.push(c),
        }
    }
    out
}

