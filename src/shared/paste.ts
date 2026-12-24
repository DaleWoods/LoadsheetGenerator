/**
 * Taking rows a user pasted in and lining them up with the columns they picked.
 *
 * People paste out of Excel, which means tabs rather than commas, usually a
 * header row, and often the leading "Type (Leave Blank)" column because they
 * copied a whole sheet. Guessing wrong here would shift every value one column
 * left - the same failure as a wrong `columnsOffset`, arrived at from the other
 * end - so each adjustment is reported back and shown to the user rather than
 * being applied silently (§6.2).
 */

import { parseCsv } from './csv.js';

export interface AlignedRows {
  rows: string[][];
  /** What was done to the paste, in words, for the screen. */
  notes: string[];
  /** Rows whose width does not match the columns; kept, and reported by the validator. */
  ragged: number;
}

/**
 * A tab anywhere on the first line settles it.
 *
 * This used to count: tabs had to outnumber the commas. But what gets pasted
 * out of Excel is tab-separated whatever is in the cells, and the cells here
 * are product descriptions - "Steel, 41mm, automatic" has two commas, so a
 * two-column paste of code and description was read as comma-separated and
 * came apart in the middle of the sentence. A tab inside a comma-separated
 * line is the rare thing; a comma inside a pasted cell is every day.
 */
function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  if (firstLine.includes('\t')) return '\t';
  const commas = (firstLine.match(/,/g) ?? []).length;
  const semicolons = (firstLine.match(/;/g) ?? []).length;
  if (semicolons > commas) return ';';
  return ',';
}

function normalise(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * A cell without the spaces a spreadsheet leaves on its ends.
 *
 * Ordinary spaces, the non-breaking one that comes out of web pages and some
 * exports, and the zero-width one that cannot be seen at all. None of them is
 * ever part of a code, and "17331268 " is not 17331268: ImpEx matches the key
 * exactly, so a code with a space on it finds nothing, and under INSERT_UPDATE
 * a key that finds nothing is a record to create.
 */
export function tidyCell(cell: string): string {
  return cell.replace(/^[\s\u200b]+|[\s\u200b]+$/g, '');
}

/**
 * A number a spreadsheet has shortened to fit its column: 1.73313E+07.
 *
 * What is copied out of a cell is what the cell shows, so the digits it
 * dropped are gone - this was 17331268, or 17331342. It cannot be put right
 * here, only caught: left alone it is loaded as a code like any other.
 */
export function isShortenedNumber(cell: string): boolean {
  return /^\d(?:[.,]\d+)?E\+\d+$/i.test(tidyCell(cell));
}

/**
 * A row that repeats the column headings rather than holding data.
 *
 * Matching is loose on purpose. The headings somebody pastes came from the CSV
 * they were sent, and WOSG's own headings vary around the same field - "Home
 * Delivery Available on site" against "Home Delivery Available on site -
 * Append". Requiring them to match exactly means the heading row is loaded as
 * data, and a row of column names is a row SAP will try to import.
 */
function looksLikeHeaderRow(row: string[], labels: string[]): boolean {
  const cells = row.map(normalise).filter((c) => c !== '');
  if (cells.length === 0) return false;
  const known = labels.map(normalise).filter((label) => label !== '');
  const matched = cells.filter((cell) =>
    known.some((label) => cell === label || cell.startsWith(label) || label.startsWith(cell)),
  ).length;
  return matched >= Math.max(1, Math.ceil(cells.length / 2));
}

export function alignPastedRows(text: string, labels: string[]): AlignedRows {
  const notes: string[] = [];
  const delimiter = detectDelimiter(text);
  if (delimiter === '\t') notes.push('Read as tab-separated, the way Excel pastes.');

  // Only the newlines around the paste come off. Trimming whitespace would eat
  // a leading empty cell - which is exactly what a sheet copied with its blank
  // type column starts with - and shift that row one column left on its own.
  const trimmed = text.replace(/^[\r\n]+/, '').replace(/[\r\n]+$/, '');
  let rows = parseCsv(trimmed, delimiter).filter((row) => row.some((cell) => cell.trim() !== ''));
  if (rows.length === 0) return { rows: [], notes, ragged: 0 };

  if (looksLikeHeaderRow(rows[0]!, labels)) {
    rows = rows.slice(1);
    notes.push('Dropped the pasted heading row.');
  }

  // A paste one column too wide whose first cell is empty on every row is a
  // sheet copied with its leading type column. The app writes that column
  // itself, so it comes off here.
  const tooWide = rows.every((row) => row.length === labels.length + 1);
  if (tooWide && rows.every((row) => (row[0] ?? '').trim() === '')) {
    rows = rows.map((row) => row.slice(1));
    notes.push('Dropped the leading blank type column - the app writes that itself.');
  }

  // Spaces on the ends of a cell come off, and it is said that they did. They
  // come with a paste from a web page or another system's export, they cannot
  // be seen in the box, and on a code they are the difference between matching
  // a product and not.
  let tidied = 0;
  rows = rows.map((row) =>
    row.map((cell) => {
      const clean = tidyCell(cell);
      if (clean !== cell && clean !== '') tidied++;
      return clean;
    }),
  );
  if (tidied > 0) {
    notes.push(`Took stray spaces off the ends of ${tidied} cell${tidied === 1 ? '' : 's'}.`);
  }

  const ragged = rows.filter((row) => row.length !== labels.length).length;
  return { rows, notes, ragged };
}

/**
 * Putting a pasted list of codes into the key column of rows that already have
 * their other values.
 *
 * This is the shape of most of the work: the sheet knows what it is setting -
 * `Goldsmiths_UK` in Display On Site, `TRUE` in a flag - and the only thing
 * left is which records it applies to. Typing the same value down ten rows by
 * hand to get there is the chore the app exists to remove.
 *
 * The last row with values is the template, so a list longer than the rows
 * already there still gets them. A list shorter than the rows drops the
 * extras, because a row nobody named a record for is a row that cannot import.
 */
export function fillKeys(rows: string[][], codes: string[]): string[][] {
  const wanted = codes.map((code) => code.trim()).filter((code) => code.length > 0);
  if (wanted.length === 0) return rows;
  const template = rows[rows.length - 1] ?? [];
  return wanted.map((code, index) => {
    const row = [...(rows[index] ?? template)];
    row[0] = code;
    return row;
  });
}

/** A pasted block of one code per line, however they were separated. */
export function parseCodeList(text: string): string[] {
  return text
    .split(/[\r\n,;\t]+/)
    .map((code) => code.trim())
    .filter((code) => code.length > 0);
}
