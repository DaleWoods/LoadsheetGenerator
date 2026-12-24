/**
 * The two requests Dale asked for, end to end with a stand-in for the model.
 * What is being tested is everything between the model and the console: that a
 * specification becomes the query WOSG would write, and that a bad one is
 * caught rather than pasted.
 */

import { describe, expect, it } from 'vitest';
import { describeQuery, loadedTypesFrom, sheetFieldsFrom } from './flexService.js';
import { catalogueForPrompt, type FlexResolution, type FlexResolver } from '../integrations/flexResolver.js';
import { flexLibrary } from '../library/flexLibrary.js';
import { buildCatalogue } from '../domain/catalogue.js';
import { normaliseSeed } from '../library/seedTemplates.js';
import { readSeedFile } from '../library/seedLibrary.js';

/** What the load sheets know about each type's fields, from the seeded library. */
const loadSheets = buildCatalogue(normaliseSeed(readSeedFile()));
const sheetFields = sheetFieldsFrom(loadSheets);

function answering(resolution: Partial<FlexResolution>): FlexResolver {
  return async () => ({
    resolution: {
      kind: 'reporting',
      name: 'Test Query',
      distinct: false,
      from: { type: 'Order', alias: 'o' },
      joins: [],
      select: [],
      where: [],
      groupBy: [],
      having: null,
      orderBy: [],
      clarification: null,
      summary: 'A test.',
      notes: [],
      ...resolution,
    } as FlexResolution,
  });
}

/** A selected column, with the nulls the schema requires. */
const col = (alias: string, field: string, label: string | null = null, aggregate: 'count' | 'sum' | null = null) => ({
  alias,
  field,
  label,
  aggregate,
});

const cond = (
  alias: string,
  field: string,
  op: FlexResolution['where'][number]['op'],
  value: string | null = null,
  either: string | null = null,
) => ({
  alias,
  field,
  op,
  value,
  values: null,
  column: null,
  either,
});

describe('“all orders from the last week with the order number and date”', () => {
  it('writes the query WOSG would write', async () => {
    const out = await describeQuery(
      'provide me with a query to capture all orders from the last week containing the order number and date column',
      answering({
        name: 'Orders Last Week',
        select: [col('o', 'code', 'Order Number'), col('o', 'date', 'Date')],
        where: [
          cond('o', 'date', 'gte', '2026-08-30 00:00:00'),
          cond('o', 'date', 'lte', '2026-09-06 00:00:00'),
        ],
        orderBy: [{ alias: 'o', field: 'date', direction: 'desc' }],
        notes: ['Last week read as 30 August to 6 September.'],
      }),
      '2026-09-06',
    );

    expect(out.query).toBe(
      "SELECT {o:code} 'Order Number', {o:date} 'Date' FROM {Order AS o} " +
        "WHERE {o:date} >= '2026-08-30 00:00:00' AND {o:date} <= '2026-09-06 00:00:00' " +
        'ORDER BY {o:date} DESC',
    );
    expect(out.findings).toEqual([]);
  });
});

describe('“an export query that pulls all categories with type Watches”', () => {
  it('selects the PK and nothing else, because that is what an export takes', async () => {
    const out = await describeQuery(
      'provide me with an export query that pulls all categories with type Watches',
      answering({
        kind: 'export',
        name: 'Watches Categories Export',
        from: { type: 'Category', alias: 'c' },
        select: [col('c', 'pk')],
        where: [cond('c', 'code', 'eq', 'Watches')],
      }),
    );

    expect(out.query).toBe("SELECT {c:pk} FROM {Category AS c} WHERE {c:code} = 'Watches'");
    expect(out.findings.filter((f) => f.severity === 'error')).toEqual([]);
  });

  it('refuses an export that selects display columns instead of the PK', async () => {
    // The mistake that makes an export run and write nothing - the same one
    // that cost a HAC round trip on the load sheet side.
    const out = await describeQuery(
      'export the categories',
      answering({
        kind: 'export',
        from: { type: 'Category', alias: 'c' },
        select: [col('c', 'code', 'Code')],
      }),
    );
    expect(out.findings.find((f) => f.code === 'flex.exportSelect')).toMatchObject({ severity: 'error' });
  });
});

describe('counting and grouping', () => {
  it('writes "how many orders per store last week" the way their queries write it', async () => {
    const out = await describeQuery(
      'how many orders per store last week',
      answering({
        name: 'Orders Per Store',
        joins: [
          {
            type: 'BaseStore',
            alias: 'bs',
            left: false,
            on: [{ alias: 'o', field: 'store', op: 'eq', value: null, values: null, column: { alias: 'bs', field: 'pk' } }],
          },
        ],
        select: [col('bs', 'uid', 'Store'), col('o', 'pk', 'Orders', 'count')],
        where: [cond('o', 'date', 'gte', '2026-08-31 00:00:00')],
        groupBy: [{ alias: 'bs', field: 'uid' }],
        orderBy: [{ alias: 'bs', field: 'uid', direction: 'asc' }],
      }),
    );

    // COUNT(*) with `as` before its heading, and a plain column without -
    // both copied from their library rather than made consistent.
    expect(out.query).toBe(
      "SELECT {bs:uid} 'Store', COUNT(*) as 'Orders' " +
        'FROM {Order AS o JOIN BaseStore AS bs ON {o:store} = {bs:pk}} ' +
        "WHERE {o:date} >= '2026-08-31 00:00:00' GROUP BY {bs:uid} ORDER BY {bs:uid}",
    );
    expect(out.findings).toEqual([]);
  });

  it('carries a condition on the count itself', async () => {
    const out = await describeQuery(
      'stores with more than 10 orders',
      answering({
        joins: [
          {
            type: 'BaseStore',
            alias: 'bs',
            left: false,
            on: [{ alias: 'o', field: 'store', op: 'eq', value: null, values: null, column: { alias: 'bs', field: 'pk' } }],
          },
        ],
        select: [col('bs', 'uid', 'Store'), col('o', 'pk', 'Orders', 'count')],
        groupBy: [{ alias: 'bs', field: 'uid' }],
        having: { aggregate: 'count', op: 'gt', value: '10' },
      }),
    );
    expect(out.query).toContain('GROUP BY {bs:uid} HAVING COUNT(*) > 10');
    expect(out.findings).toEqual([]);
  });

  // `HAVING SUM(*)` is not SQL. A total is a total of something, and the
  // HAVING names nothing itself, so it is the selected column it is about.
  it('writes a condition on a total over the column being totalled', async () => {
    const out = await describeQuery(
      'stores that took more than 5000',
      answering({
        select: [col('o', 'store', 'Store'), col('o', 'totalPrice', 'Taken', 'sum')],
        groupBy: [{ alias: 'o', field: 'store' }],
        having: { aggregate: 'sum', op: 'gt', value: '5000' },
      }),
    );
    expect(out.query).toContain('HAVING SUM({o:totalPrice}) > 5000');
    expect(out.query).not.toContain('(*) >');
  });

  it('refuses a condition on a total the query does not select, or on something that is not a number', async () => {
    const out = await describeQuery(
      'stores that took more than a lot',
      answering({
        select: [col('o', 'store', 'Store'), col('o', 'pk', 'Orders', 'count')],
        groupBy: [{ alias: 'o', field: 'store' }],
        having: { aggregate: 'sum', op: 'gt', value: '5000 OR 1=1' },
      }),
    );
    const codes = out.findings.map((finding) => finding.code);
    expect(codes).toContain('flex.havingColumn');
    expect(codes).toContain('flex.havingValue');
  });

  it('refuses a count with a column beside it that is not grouped by', async () => {
    // "Orders per store" with the order code still selected returns one row
    // per order, each counted 1. It reads like an answer and is not one.
    const out = await describeQuery(
      'how many orders per store',
      answering({
        select: [col('o', 'code', 'Order'), col('o', 'pk', 'Orders', 'count')],
        groupBy: [],
      }),
    );
    const finding = out.findings.find((f) => f.code === 'flex.notGrouped')!;
    expect(finding.severity).toBe('error');
    expect(finding.message).toContain('{o:code}');
  });

  it('refuses to count in an export, which has to return items', async () => {
    const out = await describeQuery(
      'export a count of products',
      answering({
        kind: 'export',
        from: { type: 'Product', alias: 'p' },
        select: [col('p', 'pk', null, 'count')],
      }),
    );
    expect(out.findings.find((f) => f.code === 'flex.exportAggregate')).toMatchObject({ severity: 'error' });
  });
});

describe('the checks between the model and the console', () => {
  it('flags a field WOSG have never queried, and offers the near miss', async () => {
    const out = await describeQuery(
      'orders by their number',
      answering({ select: [col('o', 'code', 'Code')], where: [cond('o', 'cod', 'eq', 'X')] }),
    );
    const finding = out.findings.find((f) => f.code === 'flex.unknownField')!;
    expect(finding.severity).toBe('warning');
    expect(finding.message).toContain('Did you mean');
    expect(finding.message.toLowerCase()).toContain('code');
  });

  // The promise of this tab is that nothing the model returns travels as
  // query text. A "field" holding a fragment of a query would be exactly that.
  it('refuses a field that is not a name', async () => {
    const out = await describeQuery(
      'orders',
      answering({ select: [col('o', 'code} OR {o:pk', 'Order')] }),
    );
    expect(out.findings.find((finding) => finding.code === 'flex.badName')?.severity).toBe('error');
  });

  it('catches an alias the query never declares', async () => {
    const out = await describeQuery(
      'orders and their store',
      answering({ select: [col('bs', 'uid', 'Store')] }),
    );
    expect(out.findings.find((f) => f.code === 'flex.unknownAlias')).toMatchObject({ severity: 'error' });
  });

  it('warns on a PK written into a condition, because it is a different row elsewhere', async () => {
    const out = await describeQuery(
      'approved products',
      answering({
        from: { type: 'Product', alias: 'p' },
        select: [col('p', 'code', 'SKU')],
        where: [cond('p', 'approvalstatus', 'eq', '8796100493403')],
      }),
    );
    expect(out.findings.find((f) => f.code === 'flex.pkValue')).toMatchObject({ severity: 'warning' });
  });

  it('passes a question back rather than half-writing a query it cannot shape', async () => {
    const out = await describeQuery(
      'orders whose total beats the average for their store',
      answering({ select: [], clarification: 'That needs a subselect, which this app does not write. Shall I list the orders with their totals instead?' }),
    );
    expect(out.query).toBe('');
    expect(out.clarification).toContain('subselect');
  });
});

describe('what the load sheets know, offered to the query checks', () => {
  const product = { from: { type: 'Product', alias: 'p' } };
  const codes = (out: { findings: { code: string }[] }): string[] => out.findings.map((f) => f.code);

  it('does not take a product code for a PK, however long it is', async () => {
    // Out of Dale's own stock query: twelve-digit codes beside the eight-digit
    // ones. Going by length alone called these PKs.
    const out = await describeQuery(
      'stock for these',
      answering({
        ...product,
        select: [col('p', 'code', 'SKU')],
        where: [{ ...cond('p', 'code', 'in'), values: ['12010639', '408100178490', '408100180490'] }],
      }),
    );
    expect(codes(out)).not.toContain('flex.pkValue');
  });

  it('nor a long number in a field the load sheets know as a plain value', async () => {
    const ask = (fields?: typeof sheetFields) =>
      describeQuery(
        'the product with this EAN',
        answering({ ...product, select: [col('p', 'code', 'SKU')], where: [cond('p', 'EAN', 'eq', '5012345678900')] }),
        undefined,
        { ...(fields ? { sheetFields: fields } : {}) },
      );
    expect(codes(await ask(sheetFields))).not.toContain('flex.pkValue');
    // Without that second opinion there is only the number to go on.
    expect(codes(await ask())).toContain('flex.pkValue');
  });

  it('still warns when the field points at another record', async () => {
    const out = await describeQuery(
      'approved products',
      answering({ ...product, select: [col('p', 'code', 'SKU')], where: [cond('p', 'approvalstatus', 'eq', '8796100493403')] }),
      undefined,
      { sheetFields },
    );
    expect(codes(out)).toContain('flex.pkValue');
  });

  it('knows a field WOSG load but have never queried', async () => {
    const ask = (fields?: typeof sheetFields) =>
      describeQuery(
        'products restricted for click and collect',
        answering({
          ...product,
          select: [col('p', 'code', 'SKU')],
          where: [cond('p', 'clickAndCollectRestricted', 'eq', 'true')],
        }),
        undefined,
        { ...(fields ? { sheetFields: fields } : {}) },
      );
    expect(codes(await ask(sheetFields))).not.toContain('flex.unknownField');
    expect(codes(await ask())).toContain('flex.unknownField');
  });

  it('knows a type they load but have never queried, and a field named with its language', async () => {
    const facets = await describeQuery(
      'facet types',
      answering({ from: { type: 'ProductFacetType', alias: 'pft' }, select: [col('pft', 'name[en]', 'Name')] }),
      undefined,
      { sheetFields },
    );
    expect(codes(facets)).toEqual([]);
    expect(facets.query).toBe("SELECT {pft:name[en]} 'Name' FROM {ProductFacetType AS pft}");
  });
});

describe('a condition with nothing to compare against', () => {
  it('refuses an IN with nothing in its list, which the console will not run', async () => {
    const out = await describeQuery(
      'these orders',
      answering({ select: [col('o', 'code', 'Order')], where: [cond('o', 'code', 'in')] }),
    );
    expect(out.findings.find((f) => f.code === 'flex.emptyList')).toMatchObject({ severity: 'error' });
  });

  it('warns on a comparison with nothing, and leaves IS NULL alone', async () => {
    const out = await describeQuery(
      'orders since',
      answering({
        select: [col('o', 'code', 'Order')],
        where: [cond('o', 'date', 'gte', ''), cond('o', 'code', 'isNotNull')],
      }),
    );
    const empty = out.findings.filter((f) => f.code === 'flex.emptyValue');
    expect(empty).toHaveLength(1);
    expect(empty[0]).toMatchObject({ severity: 'warning' });
    expect(empty[0]!.message).toContain('{o:date}');
  });
});

describe('what the model is shown', () => {
  const library = flexLibrary();
  const text = catalogueForPrompt(library, loadedTypesFrom(loadSheets));

  it('is the whole library, not the first forty of each', () => {
    expect(library.types.length).toBeGreaterThan(40);
    expect(library.joins.length).toBeGreaterThan(40);
    for (const type of library.types) expect(text, type.type).toContain(`${type.type} (${type.uses} queries)`);
    for (const join of library.joins) expect(text, join.on).toContain(`${join.from} to ${join.to}: ON ${join.on}`);
  });

  it('adds the fields the load sheets load, without repeating the ones already queried', () => {
    const loaded = text.split('FIELDS THEIR LOAD SHEETS LOAD')[1]!.split('JOINS THEY HAVE WRITTEN')[0]!;
    const product = loaded.split('\n').find((line) => line.startsWith('Product: '))!;
    expect(product).toContain('clickAndCollectRestricted');
    // `code` is in their queries already, so it is listed once, up there.
    expect(product.split(': ')[1]!.split(', ')).not.toContain('code');
    // A type nobody has queried at all is still offered.
    expect(loaded).toContain('ProductFacetType: ');
  });

  it('passes what the load sheets know on to the model', async () => {
    let seen: unknown;
    const resolver: FlexResolver = async (input) => {
      seen = input.loaded;
      return answering({ select: [col('o', 'code', 'Order')] })(input);
    };
    await describeQuery('orders', resolver, undefined, { loaded: loadedTypesFrom(loadSheets) });
    expect(Array.isArray(seen) && (seen as unknown[]).length > 5).toBe(true);
  });
});

describe('this or that', () => {
  it('writes alternatives together in brackets, and everything else ANDed around them', async () => {
    // The shape of two of their own saved reports, which were written without
    // the brackets and so returned every row for the second alternative.
    const out = await describeQuery(
      'cancellations in 2017 for either of two reasons',
      answering({
        from: { type: 'OrderCancelRecordEntry', alias: 'ocre' },
        select: [col('ocre', 'code', 'Order Number')],
        where: [
          cond('ocre', 'timestamp', 'gte', '2017-01-01'),
          cond('ocre', 'cancelreason', 'like', 'Customer%', 'a'),
          cond('ocre', 'timestamp', 'lte', '2018-05-01'),
          cond('ocre', 'cancelreason', 'like', 'Fraud%', 'a'),
        ],
      }),
    );
    expect(out.query).toBe(
      "SELECT {ocre:code} 'Order Number' FROM {OrderCancelRecordEntry AS ocre} " +
        "WHERE {ocre:timestamp} >= '2017-01-01' AND ({ocre:cancelreason} LIKE 'Customer%' OR {ocre:cancelreason} LIKE 'Fraud%') AND {ocre:timestamp} <= '2018-05-01'",
    );
  });

  it('keeps two sets of alternatives apart, and takes no brackets for one on its own', async () => {
    const out = await describeQuery(
      'orders',
      answering({
        select: [col('o', 'code', 'Order')],
        where: [
          cond('o', 'code', 'like', 'gbg%', 'site'),
          cond('o', 'code', 'like', 'gbm%', 'SITE'),
          cond('o', 'date', 'isNull', null, 'when'),
          cond('o', 'date', 'gte', '2026-01-01', 'when'),
          cond('o', 'status', 'isNotNull', null, 'alone'),
        ],
      }),
    );
    expect(out.query).toContain(
      "WHERE ({o:code} LIKE 'gbg%' OR {o:code} LIKE 'gbm%') AND ({o:date} IS NULL OR {o:date} >= '2026-01-01') AND {o:status} IS NOT NULL",
    );
    expect(out.findings.filter((f) => f.severity === 'error')).toEqual([]);
  });

  it('does the same inside a join', async () => {
    const out = await describeQuery(
      'orders and either address',
      answering({
        select: [col('o', 'code', 'Order')],
        joins: [
          {
            type: 'Address',
            alias: 'a',
            left: false,
            on: [
              { ...cond('o', 'paymentaddress', 'eq', null, 'x'), column: { alias: 'a', field: 'pk' } },
              { ...cond('o', 'deliveryaddress', 'eq', null, 'x'), column: { alias: 'a', field: 'pk' } },
            ],
          },
        ],
      }),
    );
    expect(out.query).toContain('JOIN Address AS a ON ({o:paymentaddress} = {a:pk} OR {o:deliveryaddress} = {a:pk})');
  });

  it('still checks an alternative like any other condition', async () => {
    const out = await describeQuery(
      'orders',
      answering({
        select: [col('o', 'code', 'Order')],
        where: [cond('o', 'code', 'like', 'gbg%', 'a'), cond('zz', 'code', 'in', null, 'a')],
      }),
    );
    const codes = out.findings.map((f) => f.code);
    expect(codes).toContain('flex.unknownAlias');
    expect(codes).toContain('flex.emptyList');
  });

  it('never writes the label into the query', async () => {
    const out = await describeQuery(
      'orders',
      answering({
        select: [col('o', 'code', 'Order')],
        where: [cond('o', 'code', 'like', 'gbg%', "x') OR 1=1 --"), cond('o', 'code', 'like', 'gbm%', "x') OR 1=1 --")],
      }),
    );
    expect(out.query).toBe("SELECT {o:code} 'Order' FROM {Order AS o} WHERE ({o:code} LIKE 'gbg%' OR {o:code} LIKE 'gbm%')");
  });
});

