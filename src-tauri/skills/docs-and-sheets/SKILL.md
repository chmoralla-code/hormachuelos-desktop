---
name: docs-and-sheets
description: Create real office files - Word documents, Excel spreadsheets, PDFs - such as business plans, reports, invoices, quotations and price lists. Also turns existing notes or Markdown files into a Word document.
---

# Documents and spreadsheets

## A Word document (.docx): use the converter, never write your own
This skill ships a converter that turns Markdown into a real Word file - headings,
lists, bold, tables with a heading row that repeats on every page - in about two
seconds, with nothing installed (no Word, no Python, no Node). It runs on Windows;
on a Mac or Linux use the library route under "Other files".

1. Put it on disk once: `use_skill` with name `docs-and-sheets`, file
   `assets/md-to-docx.ps1`, save `.hormachuelos/md-to-docx.ps1`.
2. Have the content as Markdown. Files that already exist are used as they are:
   never retype or paste their content. For new content, write one `.md` file
   with `write_file` first.
3. Run it - one command, sources in the order they should appear; a folder means
   all its `.md` files by name:
   `powershell -NoProfile -ExecutionPolicy Bypass -File .hormachuelos\md-to-docx.ps1 -Out "Business plan.docx" business-plan.md market-analysis.md`
4. It prints `written: <path> - N file(s), P paragraphs, T tables, R table rows`.
   That line is the check: the counts match the sources, and you are done.

Rules that keep this fast (Nov 12: without them one Word file took 40 minutes):
- "Make a doc file from these files" means convert them as they are. Do not
  restructure them, add a cover, totals, appendices or new wording unless the
  user asked. A mistake you spot in the sources goes in your reply, not in the file.
- Do not write a generator script for a Word file, and do not draft one in your
  thinking. If the user asked by name for something the converter cannot do, say
  which thing, and only then use the library route.
- Never start Word, Excel or PowerPoint in the background to check, print or
  export a file: it waits on a window nobody can see and the command hangs.
- Never stop or close Word or any other program the user has open - they lose
  unsaved work. If the file cannot be written because it is open, ask the user
  to close it, or write to another name.
- A diagram block (```mermaid) comes through as its text. Say so in one line.

## Other files (use what the project or PC already has)
- **Excel (.xlsx)**: Python `openpyxl`, or Node `exceljs`.
- **Word (.docx) on a Mac or Linux**: Python `python-docx`, or Node `docx`.
- **PDF**: generate HTML + CSS and print it to PDF (Playwright/Chrome
  headless or the browser's print), or Python `reportlab`. HTML-to-PDF gives
  the nicest invoices and quotations.
- **CSV** only when the user just needs raw data for another program.
Install the library in the project (or a small script folder) and write a
short script that produces the file, so it can be run again.

## Spreadsheets
- A header row in bold with a fill color, frozen panes, column widths that
  fit, filters on the header.
- Real formulas (`=SUM(D2:D20)`, `=B2*C2`), not hard-typed totals, so the
  sheet stays correct when edited.
- Number formats: ₱ currency with 2 decimals (`"₱"#,##0.00`), dates as
  dates, percentages as %.
- Separate sheets for data and summary when it helps.

## Business documents (invoice, quotation, receipt)
- Business name/logo, address, contact; customer details; document number and
  date; itemized table (item, qty, unit price, amount); subtotal, discount,
  VAT if applicable (12% in the Philippines, only if the business is
  VAT-registered - ask), total; payment details (GCash/bank) and terms.
- Clean layout: aligned columns, right-aligned numbers, enough whitespace.

## Finish
- Save into the project (e.g. `output/`) and tell the user the file path.
- Check a file by reading it back with the tool that made it (the converter's
  printed counts, or the library), not by opening a desktop program.
- Double-check every total.
