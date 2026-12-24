import { describe, expect, it } from 'vitest';
import { buildCatalogue } from './catalogue.js';
import { composeSpec } from './compose.js';
import { generateLoadSheet } from './generate.js';
import { aliasFor, buildExportQuery, catalogVersionValues, selectionProblems } from './exportQuery.js';
import { packageLoadSheet } from './packageSheet.js';
import { normaliseSeed } from '../library/seedTemplates.js';
import { readSeedFile } from '../library/seedLibrary.js';
import type { ExportSelection, LoadSheetSpec } from '../../shared/spec.js';

const templates = normaliseSeed(readSeedFile());
const catalogue = buildCatalogue(templates);
const context = { templates, catalogue };
const at = { generatedAt: '2026-09-05' };

function exportSheet(name: string, fields: string[], selection: ExportSelection) {
  return generateLoadSheet(
    composeSpec({ name, itemType: 'Product', fields: fields.map((field) => ({ name: field })), export: selection }, context),
    context,
    at,
  );
}

describe("the query written the way WOSG write one", () => {
  it('aliases an item type by its initials, as their query library does', () => {
    // Catalog AS c, CatalogVersion AS cv, BaseStore AS bs, AurumPriceRow AS pr:
    // the rule is consistent across docs/wosg-flexisearch-queries.md.
    expect(aliasFor('Product')).toBe('p');
    expect(aliasFor('CatalogVersion')).toBe('cv');
    expect(aliasFor('ProductFacetType')).toBe('pft');
    expect(aliasFor('VariantProduct')).toBe('vp');
    expect(aliasFor('AurumPointOfService')).toBe('apos');
  });

  it('restricts the catalog version in the ON clauses, as their scripts do', () => {
    const built = buildExportQuery(
      { kind: 'skuWildcard', pattern: '17%' },
      { itemType: 'Product', catalogVersion: { catalogId: 'masterProductCatalog', version: 'Staged' } },
    );

    // Their form, from two independent queries in the library:
    //   FROM {product as p join catalogversion as cv on {p.catalogversion}={cv.pk}
    //   JOIN catalog as c on {cv.catalog}={c.pk}}
    //   WHERE {c.id}='masterProductCatalog' and {cv.version}='Staged'
    expect(built.query).toContain("JOIN CatalogVersion AS cv ON {p:catalogversion} = {cv.pk} and {cv.version} = 'Staged'");
    expect(built.query).toContain("JOIN Catalog as c ON {c.pk} = {cv.Catalog} and {c.id} = 'masterProductCatalog'");

    // The subselect this replaced, and the macro that must never appear.
    expect(built.query).not.toContain('IN ({{');
    expect(built.query).not.toContain('$catalogVersion');
  });

  it('warns when a PK has found its way into the query, but not on a SKU', () => {
    const spec = (selection: ExportSelection): LoadSheetSpec =>
      composeSpec(
        { name: 'Approved Export', itemType: 'Product', fields: [{ name: 'akamaiRoundel' }], direction: 'export', export: selection },
        context,
      );

    // 8796100493403 is "Approved" in one environment and something else in the
    // next, so a script carrying it returns nothing there rather than failing.
    const withPk = generateLoadSheet(
      spec({ kind: 'attributeWildcard', attribute: 'approvalStatus', pattern: '8796100493403' }),
      context,
      at,
    );
    expect(withPk.findings.find((f) => f.code === 'export.pkInQuery')).toMatchObject({ severity: 'warning' });

    // A SKU is not a PK and must not be treated as one - and theirs run to
    // twelve digits, which going by length alone took for one.
    const withSku = generateLoadSheet(
      spec({ kind: 'skuList', codes: ['17331268', '17331097', '408100178490'] }),
      context,
      at,
    );
    expect(withSku.findings.find((f) => f.code === 'export.pkInQuery')).toBeUndefined();
  });

  it('leaves the joins out when there is no catalog version to restrict to', () => {
    const built = buildExportQuery({ kind: 'skuWildcard', pattern: '17%' }, { itemType: 'ProductFacetType' });
    expect(built.query).toBe("select {pft.pk} FROM {ProductFacetType as pft} where {pft.code} LIKE '17%'");
  });
});

describe('the catalog version an export restricts to', () => {
  it('is read out of the script own macros, as values', () => {
    expect(
      catalogVersionValues([
        ['productCatalog', 'masterProductCatalog'],
        ['catalogVersion', "catalogversion(catalog(id[default=$productCatalog]),version[default='Staged'])[unique=true]"],
      ]),
    ).toEqual({ catalogId: 'masterProductCatalog', version: 'Staged' });
  });

  it('reads a catalog hard-coded in place of the macro, as the category scripts do', () => {
    expect(
      catalogVersionValues([
        ['catalogVersion', "catalogVersion(catalog(id[default='Goldsmiths_UK_ProductCatalog']),version[default='Staged'])[unique=true]"],
      ]),
    ).toEqual({ catalogId: 'Goldsmiths_UK_ProductCatalog', version: 'Staged' });
  });

  it('gives up rather than guessing', () => {
    expect(catalogVersionValues([['lang', 'en']])).toBeNull();
    expect(catalogVersionValues([['catalogVersion', 'catalogversion(catalog(id),version)']])).toBeNull();
  });
});

describe('the three export patterns', () => {
  it('pulls an explicit list of codes', () => {
    const out = exportSheet('Roundel Export', ['akamaiRoundel'], {
      kind: 'skuList',
      codes: ['17331268', '17331097'],
    });
    expect(out.impex.content).toContain("{p.code} in ('17331268', '17331097')");
    // The column order is WOSG's own for an export: catalogVersion, then the key.
    expect(out.impex.content).toContain('INSERT_UPDATE Product;$catalogVersion;code[unique=true];akamaiRoundel');
  });

  it('pulls a code wildcard', () => {
    const out = exportSheet('Special Brand Wildcard', ['specialBrandField1'], {
      kind: 'skuWildcard',
      pattern: '173%',
    });
    expect(out.impex.content).toContain("{p.code} LIKE '173%'");
  });

  it('pulls everything that has a value, for an attribute wildcard', () => {
    const out = exportSheet('Roundel Wildcard', ['akamaiRoundel'], {
      kind: 'attributeWildcard',
      attribute: 'akamaiRoundel',
      pattern: '%',
    });
    expect(out.impex.content).toContain('{p.akamaiRoundel} IS NOT NULL');

    const matching = buildExportQuery(
      { kind: 'attributeWildcard', attribute: 'akamaiRoundel', pattern: 'sale%' },
      { itemType: 'Product' },
    );
    expect(matching.query).toContain("{p.akamaiRoundel} LIKE 'sale%'");
  });

  it('restricts to one catalog version, with values rather than the macro', () => {
    const out = exportSheet('Roundel Export', ['akamaiRoundel'], { kind: 'skuList', codes: ['17331268'] });
    // The macro expands to a column definition; ImpEx substitutes macros
    // everywhere, so one inside the query would paste that into the SQL.
    const query = /exportItemsFlexibleSearch\(""(.+?)""\)/.exec(out.impex.content)![1]!;
    expect(query).not.toMatch(/\$[A-Za-z_]/);
    expect(query).toContain("{c.id} = 'masterProductCatalog'");
    expect(query).toContain("{cv.version} = 'Staged'");
  });

  it('writes to products.csv, whatever the sheet is called, as theirs do', () => {
    // 28 of their 34 export scripts write products.csv - it is picked up from
    // HAC straight after the run, so it is a scratch name, not an archive one.
    const out = exportSheet('Roundel Export', ['akamaiRoundel'], { kind: 'skuList', codes: ['17331268'] });
    expect(out.impex.content).toContain('"#% impex.setTargetFile( ""products.csv"" );"');
    expect(out.summary).toContain('writing products.csv inside SAP Commerce for you to collect');
  });

  it('comes out as one file, not a zip', async () => {
    const out = exportSheet('Roundel Export', ['akamaiRoundel'], { kind: 'skuList', codes: ['17331268'] });
    expect(out.csvs).toEqual([]);
    const bundle = await packageLoadSheet(out);
    expect(bundle.filename).toBe('RoundelExport.impex');
    expect(bundle.contentType).toBe('text/plain; charset=utf-8');
  });

  it('no longer warns that the mechanics are unverified, because they are not', () => {
    // The caveat stood while setTargetFile and exportItemsFlexibleSearch were
    // written from the ImpEx documentation. The scripts themselves are in the
    // library now and exportShape.test.ts reproduces three of them line for
    // line, so the warning would be telling the user to check something that
    // has been checked - which is how a real warning gets ignored.
    const out = exportSheet('Roundel Export', ['akamaiRoundel'], { kind: 'skuList', codes: ['17331268'] });
    expect(out.findings.find((f) => f.code === 'export.mechanicsUnverified')).toBeUndefined();
    expect(out.impex.content).not.toContain('CHECK ONCE');
    expect(out.packageable).toBe(true);
  });
});

describe('an export of something that has no catalog version', () => {
  const sheet = (itemType: string, fields: string[]) =>
    generateLoadSheet(
      composeSpec(
        { name: `${itemType} export`, itemType, fields: fields.map((name) => ({ name })), export: { kind: 'skuWildcard', pattern: '%' } },
        context,
      ),
      context,
      at,
    ).impex.content;

  it('leaves the catalog version off a facet type, as their own export of one does', () => {
    // Theirs: select {p.PK} from {ProductFacetType as p}, under a header with
    // no $catalogVersion. A facet type has no such attribute to restrict on.
    const content = sheet('ProductFacetType', ['name']);
    expect(content).not.toContain('catalogversion');
    expect(content).not.toContain('$catalogVersion');
    expect(content).toContain("select {pft.pk} FROM {ProductFacetType as pft} where {pft.code} LIKE '%'");
  });

  it('leaves it off an order too', () => {
    const content = sheet('Order', ['consignments']);
    expect(content).not.toContain('catalogversion');
    expect(content).toContain("select {o.pk} FROM {Order as o} where {o.code} LIKE '%'");
  });

  it('keeps it where the type has one', () => {
    for (const itemType of ['Product', 'Category']) {
      const field = catalogue.forItemType(itemType).find((entry) => entry.kind === 'attribute' && !entry.keyColumn)!;
      const content = sheet(itemType, [field.attribute]);
      expect(content, itemType).toContain('$catalogVersion');
      expect(content, itemType).toMatch(/JOIN CatalogVersion AS cv ON \{\w+:catalogversion\} = \{cv\.pk\}/);
    }
  });
});

describe('an export that would pull the wrong rows', () => {
  it('refuses a list with nothing in it', () => {
    const out = exportSheet('Empty', ['akamaiRoundel'], { kind: 'skuList', codes: [] });
    expect(out.findings.find((f) => f.code === 'export.noCodes')?.severity).toBe('error');
    expect(out.packageable).toBe(false);
  });

  it('refuses a code carrying a quote rather than escaping it away', () => {
    // A quote in a product code means the list was mangled somewhere on its way
    // here; guessing what was meant is how the wrong rows get exported.
    expect(selectionProblems({ kind: 'skuList', codes: ["17331268' OR 1=1 --"] })).toContainEqual(
      expect.objectContaining({ code: 'export.badCode' }),
    );
    const out = exportSheet('Injected', ['akamaiRoundel'], { kind: 'skuList', codes: ["17331268' OR 1=1 --"] });
    expect(out.packageable).toBe(false);
  });

  it('refuses a wildcard with no pattern', () => {
    const out = exportSheet('No pattern', ['akamaiRoundel'], { kind: 'skuWildcard', pattern: '  ' });
    expect(out.findings.find((f) => f.code === 'export.noPattern')?.severity).toBe('error');
  });

  it('still flags an attribute the library does not have', () => {
    const out = exportSheet('Editors Pick Export', ['isEditorsPick'], { kind: 'skuWildcard', pattern: '173%' });
    expect(out.findings.find((f) => f.code === 'column.unverified')).toBeDefined();
    expect(out.impex.content).toContain('UNVERIFIED COLUMN: isEditorsPick');
  });
});

describe('a selection that would break out of the line it is written on', () => {
  // The query sits inside one quoted line of the script. A double quote ends
  // that quoting just as a single quote ends a value inside the query.
  it('refuses a code carrying either kind of quote, or a line break', () => {
    for (const code of ['1733"1268', "1733'1268", '1733\n1268']) {
      expect(selectionProblems({ kind: 'skuList', codes: [code] }).map((p) => p.code)).toContain('export.badCode');
    }
    expect(selectionProblems({ kind: 'skuList', codes: ['17331268'] })).toEqual([]);
  });

  it('refuses an attribute that is not a name, since it is written between braces', () => {
    const problems = selectionProblems({ kind: 'attributeWildcard', attribute: 'code} or {p.pk', pattern: '%' });
    expect(problems.map((p) => p.code)).toContain('export.badAttribute');
    expect(selectionProblems({ kind: 'attributeWildcard', attribute: 'roundel', pattern: '%' })).toEqual([]);
  });

  it('refuses a target file that is not a plain file name', () => {
    const problems = selectionProblems({ kind: 'skuWildcard', pattern: '173%', targetFile: 'out"" ); "#% evil' });
    expect(problems.map((p) => p.code)).toContain('export.badTargetFile');
    expect(selectionProblems({ kind: 'skuWildcard', pattern: '173%', targetFile: 'products.csv' })).toEqual([]);
  });
});
