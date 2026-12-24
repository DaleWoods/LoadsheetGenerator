import { describe, expect, it } from 'vitest';
import { buildCatalogue } from './catalogue.js';
import { composeSpec } from './compose.js';
import { generateLoadSheet } from './generate.js';
import { capFindings, readScript, validate } from './validate.js';
import { normaliseSeed } from '../library/seedTemplates.js';
import { readSeedFile } from '../library/seedLibrary.js';
import type { LoadSheetSpec } from '../../shared/spec.js';

const templates = normaliseSeed(readSeedFile());
const catalogue = buildCatalogue(templates);
const context = { templates, catalogue };
const at = { generatedAt: '2026-09-04' };

function flagSpec(rows: string[][]): LoadSheetSpec {
  return composeSpec(
    { name: 'Use Png Image Format', itemType: 'Product', fields: [{ name: 'usePngImageFormat' }], rows },
    context,
  );
}

describe('reading a generated script back', () => {
  it('finds the header line and the include call that belongs to it', () => {
    const out = generateLoadSheet(flagSpec([]), context, at);
    const blocks = readScript(out.impex.content);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      op: 'INSERT_UPDATE',
      itemType: 'Product',
      include: { file: 'UsePngImageFormat.csv', encoding: 'UTF-8', delimiter: ',', linesToSkip: 1, columnsOffset: 0 },
    });
    expect(blocks[0]!.columns).toEqual(['code[unique=true]', 'usePngImageFormat[default=False]', '$catalogVersion']);
  });
});

describe('codes a spreadsheet has damaged', () => {
  const check = (rows: string[][]) => {
    const out = generateLoadSheet(flagSpec(rows), context, at);
    return { out, codes: out.findings.map((f) => `${f.severity} ${f.code}`) };
  };

  it('refuses a code shortened to scientific notation', () => {
    // What a narrow column shows for 17331268, and what copying it gives.
    const { out, codes } = check([
      ['1.73313E+07', 'TRUE'],
      ['17331097', 'TRUE'],
    ]);
    expect(codes).toContain('error csv.shortenedNumber');
    expect(out.packageable).toBe(false);
    expect(out.findings.find((f) => f.code === 'csv.shortenedNumber')).toMatchObject({ row: 2 });
  });

  it('refuses a code with a space on the end of it', () => {
    // Not reachable from the page, which takes them off as rows are pasted.
    const { out, codes } = check([
      ['17331268 ', 'TRUE'],
      ['\u00a017331097', 'TRUE'],
    ]);
    expect(codes.filter((c) => c === 'error csv.keySpaces')).toHaveLength(2);
    expect(out.packageable).toBe(false);
  });

  it('has nothing to say about codes as they should be', () => {
    const { out, codes } = check([
      ['17331268', 'TRUE'],
      ['408100178490', 'FALSE'],
    ]);
    expect(codes).toEqual([]);
    expect(out.packageable).toBe(true);
  });
});

describe('the checks that stop a broken zip', () => {
  it('catches an offset that does not match the CSV that was written', () => {
    // The See More Styles bug, staged deliberately: a CSV with the leading
    // blank type column, and an offset of -1 copied from somewhere it did not
    // belong. Every value would land one column left and SAP would report
    // "unknown type" on the first row.
    const spec = flagSpec([['17331268', 'TRUE']]);
    spec.blocks[0]!.csv!.columnsOffset = -1;
    const out = generateLoadSheet(spec, context, at);
    const offset = out.findings.find((f) => f.code === 'csv.offsetLayout')!;
    expect(offset.severity).toBe('error');
    expect(offset.message).toContain('unknown type');
    expect(out.packageable).toBe(false);
  });

  it('catches a CSV with the wrong number of columns', () => {
    const spec = flagSpec([['17331268', 'TRUE']]);
    const out = generateLoadSheet(spec, context, at);
    // Same script, a CSV a column short - as if it had been edited after generation.
    const damaged = {
      ...out,
      csvs: [{ ...out.csvs[0]!, content: 'Type (Leave Blank),SKU,Use Png Image Format\r\n,17331268,TRUE\r\n' }],
    };
    const findings = validate({ resolved: out.resolved, impex: out.impex, csvs: damaged.csvs });
    expect(findings.find((f) => f.code === 'csv.columnCount')).toMatchObject({
      severity: 'error',
      message: expect.stringContaining('has 3 columns'),
    });
  });

  it('catches headings that no longer line up with the header line', () => {
    const out = generateLoadSheet(flagSpec([]), context, at);
    const swapped = out.csvs[0]!.content.replace(
      'Type (Leave Blank),SKU,Use Png Image Format [default=False],Catalogue Version (Leave Blank)',
      'Type (Leave Blank),Use Png Image Format [default=False],SKU,Catalogue Version (Leave Blank)',
    );
    const findings = validate({
      resolved: out.resolved,
      impex: out.impex,
      csvs: [{ ...out.csvs[0]!, content: swapped }],
    });
    expect(findings.filter((f) => f.code === 'csv.headerOrder')).toHaveLength(2);
  });

  it('refuses a value that is not TRUE or FALSE in a flag the library declares', () => {
    const out = generateLoadSheet(flagSpec([['17331268', 'Y']]), context, at);
    expect(out.findings.find((f) => f.code === 'csv.booleanValue')).toMatchObject({ severity: 'error', row: 2 });
    expect(out.packageable).toBe(false);
  });

  it('only warns on a flag the library infers rather than declares', () => {
    // isSpecialOrder never carries [default=...]; the library infers it is a
    // flag from the sheets it appears in. That is not enough to block a zip.
    const out = generateLoadSheet(
      composeSpec(
        { name: 'Is Special Order', itemType: 'Product', fields: [{ name: 'isSpecialOrder' }], rows: [['17331268', 'Y']] },
        context,
      ),
      context,
      at,
    );
    const finding = out.findings.find((f) => f.code === 'csv.booleanValue')!;
    expect(finding.severity).toBe('warning');
    expect(finding.message).toContain('only infers');
    expect(out.packageable).toBe(true);
  });

  it('catches one row that lost its key among rows that have one', () => {
    const out = generateLoadSheet(flagSpec([['17331268', 'TRUE'], ['', 'TRUE']]), context, at);
    expect(out.findings.find((f) => f.code === 'csv.keyEmpty')).toMatchObject({ severity: 'error', row: 3 });
    expect(out.packageable).toBe(false);
  });

  it('catches a row of the wrong width', () => {
    const out = generateLoadSheet(flagSpec([['17331268', 'TRUE']]), context, at);
    const short = validate({
      resolved: out.resolved,
      impex: out.impex,
      csvs: [{ ...out.csvs[0]!, content: `${out.csvs[0]!.content.split('\r\n')[0]}\r\n,17331268\r\n` }],
    });
    expect(short.find((f) => f.code === 'csv.rowWidth')).toMatchObject({ severity: 'error' });
  });

  it('treats rows with the value filled and every key blank as a sheet to finish', () => {
    // "Add Goldsmiths to display on site for 10 SKUs" names the value for
    // every row and none of the SKUs. Writing the headings only made somebody
    // type the same value ten times by hand; refusing the zip over the empty
    // key would make the app useless for the request it was given.
    const out = generateLoadSheet(flagSpec([['', 'TRUE'], ['', 'TRUE']]), context, at);

    expect(out.findings.find((f) => f.code === 'csv.keyEmpty')).toBeUndefined();
    expect(out.packageable).toBe(true);

    const pending = out.findings.find((f) => f.code === 'csv.rowsPending')!;
    expect(pending.severity).toBe('warning');
    // It has to name what is still missing, or it is just a shrug.
    expect(pending.message).toContain('"SKU"');
    expect(pending.message).toContain('check the values already there');

    // And the values it did write are really in the file.
    expect(out.csvs[0]!.content.split('\r\n')[1]).toBe(',,TRUE,');
  });

  it('refuses a row that is short rather than filling in the gap', () => {
    // A padded row looks correct to every check downstream, so the missing
    // value would be decided silently. Written as it came in, it is caught.
    const out = generateLoadSheet(flagSpec([['17331268']]), context, at);
    expect(out.findings.find((f) => f.code === 'csv.rowWidth')).toMatchObject({ severity: 'error', row: 2 });
    expect(out.packageable).toBe(false);
  });

  it('refuses a row with more values than there are columns', () => {
    const out = generateLoadSheet(flagSpec([['17331268', 'TRUE', '', 'extra']]), context, at);
    expect(out.findings.find((f) => f.code === 'csv.rowWidth')).toMatchObject({ severity: 'error' });
    expect(out.packageable).toBe(false);
  });

  it('notices a value in a column that is always left blank', () => {
    // A row that has slipped a column puts a SKU where the catalogue version
    // goes. The column is legitimately fillable, so this is a warning, not a
    // refusal - but it is the shape of the bug worth pointing at.
    const out = generateLoadSheet(flagSpec([['17331268', 'TRUE', '17331097']]), context, at);
    expect(out.findings.find((f) => f.code === 'csv.blankColumnValue')).toMatchObject({
      severity: 'warning',
      message: expect.stringContaining('slipped a column'),
    });
  });

  it('catches the same field ticked twice', () => {
    const out = generateLoadSheet(
      composeSpec(
        { name: 'Twice', itemType: 'Product', fields: [{ name: 'metaKeywords' }, { name: 'metaKeywords' }] },
        context,
      ),
      context,
      at,
    );
    expect(out.findings.find((f) => f.code === 'columns.duplicate')?.severity).toBe('error');
  });

  it('catches a macro used in a column but never declared', () => {
    const spec = flagSpec([]);
    spec.blocks[0]!.columns.push({ kind: 'macro', name: '$approved' });
    const out = generateLoadSheet(spec, context, at);
    // $approved resolves from the library, so this one is legitimate and declared.
    expect(out.findings.find((f) => f.code === 'macro.undeclared')).toBeUndefined();
    expect(out.impex.content).toContain("$approved=approvalstatus(code)[default='unapproved']");

    const unknown = flagSpec([]);
    unknown.blocks[0]!.columns.push({ kind: 'macro', name: '$notAMacro' });
    expect(generateLoadSheet(unknown, context, at).findings.find((f) => f.code === 'macro.undeclared')).toMatchObject({
      severity: 'error',
    });
  });

  it('says when it had nothing close to copy the offset from', () => {
    const out = generateLoadSheet(
      composeSpec({ name: 'Editors Pick', itemType: 'Product', fields: [{ name: 'isEditorsPick' }] }, context),
      context,
      at,
    );
    expect(out.findings.find((f) => f.code === 'csv.offsetDefault')).toMatchObject({ severity: 'info' });
  });
});

describe('a problem that runs the length of the sheet', () => {
  // A paste one column out is the same sentence once per row. The screen needs
  // to know what it is and how far it goes, not to be sent it five thousand times.
  it('is said a few times and then counted, without losing the refusal', () => {
    const rows = Array.from({ length: 5000 }, (_, index) => [String(17000000 + index), 'TRUE', '', 'one too many']);
    const out = generateLoadSheet(flagSpec(rows), context, at);

    const width = out.findings.filter((finding) => finding.code === 'csv.rowWidth');
    expect(width).toHaveLength(21);
    expect(width.at(-1)!.message).toMatch(/4,980 more rows/);
    // Still an error, still refused, and the summary still counts every one.
    expect(out.packageable).toBe(false);
    expect(out.summary).toMatch(/5000 problems/);
  });

  it('leaves a short list exactly as it was', () => {
    const findings = [
      { severity: 'error' as const, code: 'csv.rowWidth', message: 'row 2' },
      { severity: 'warning' as const, code: 'key.missing', message: 'no key' },
    ];
    expect(capFindings(findings)).toEqual(findings);
  });
});

describe('text that is written onto a line of the script', () => {
  it('keeps the name on the comment line it belongs to', () => {
    const spec = composeSpec(
      { name: 'A name\nREMOVE Product;code[unique=true]', itemType: 'Product', fields: [{ name: 'usePngImageFormat' }] },
      context,
    );
    const out = generateLoadSheet(spec, context, at);
    expect(out.impex.content.split(/\r?\n/)[0]).toBe('# A name REMOVE Product;code[unique=true]');
    expect(readScript(out.impex.content)).toHaveLength(1);
  });
});
