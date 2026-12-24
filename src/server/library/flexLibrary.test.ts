import { describe, expect, it } from 'vitest';
import { flexLibrary, parseFlexLibrary } from './flexLibrary.js';

const library = flexLibrary();
const find = (type: string) => library.types.find((t) => t.type.toLowerCase() === type.toLowerCase());

describe('what the app knows about querying, read from WOSGs own queries', () => {
  it('finds the types they query most, Order first', () => {
    expect(library.types.length).toBeGreaterThan(40);
    expect(library.types[0]!.type.toLowerCase()).toBe('order');
    for (const type of ['Product', 'OrderEntry', 'OrderStatus', 'BaseStore', 'Address', 'Customer']) {
      expect(find(type), type).toBeDefined();
    }
  });

  it('knows the fields they name on a type', () => {
    const order = find('Order')!.fields.map((f) => f.toLowerCase());
    expect(order).toEqual(expect.arrayContaining(['code', 'date', 'deliveryaddress', 'status']));
    expect(find('Product')!.fields.map((f) => f.toLowerCase())).toEqual(
      expect.arrayContaining(['code', 'approvalstatus']),
    );
  });

  it('keeps the join conditions whole, not cut off at the first brace', () => {
    const join = library.joins.find(
      (j) => j.from.toLowerCase() === 'orderentry' && j.to.toLowerCase() === 'order',
    )!;
    expect(join.on).toBe('{OE:ORDER}={O:PK}');
  });

  it('keeps their note on what the approval-status PKs mean', () => {
    expect(library.notes.join(' ')).toContain('8796100493403 = Approved');
  });

  it('resolves an alias inside the query that declares it, not across the file', () => {
    // Two queries, each aliasing something different to `p`. Resolved across
    // the file, Product would be credited with a PriceRow field.
    const parsed = parseFlexLibrary(
      [
        'SELECT {p:code} FROM {Product AS p}',
        '',
        'SELECT {p:kschl} FROM {AurumPriceRow AS p}',
      ].join('\n'),
    );
    const product = parsed.types.find((t) => t.type === 'Product')!;
    const price = parsed.types.find((t) => t.type === 'AurumPriceRow')!;
    expect(product.fields).toEqual(['code']);
    expect(price.fields).toEqual(['kschl']);
  });

  it('reads a query whose own lines are separated by blank lines', () => {
    // Which is how the whole library is formatted, and reading it as
    // blank-line-separated blocks left every query without its FROM.
    const parsed = parseFlexLibrary(
      ["SELECT {P:CODE} 'Article'", '', 'FROM { PRODUCT AS P', '', '}', '', "WHERE {P:CODE} LIKE '17%'"].join('\n'),
    );
    expect(parsed.types.find((t) => t.type === 'PRODUCT')?.fields.map((f) => f.toLowerCase())).toEqual(['code']);
  });

  it('names a join from its own condition, not from the type the query starts with', () => {
    // The shape of most of their order reports: FROM the order entry, and
    // everything else joined to the order. Read as joins from the first type,
    // more than half the list named a pair the condition was not about.
    const parsed = parseFlexLibrary(
      [
        "SELECT {O:CODE} 'Order', {OS:NAME} 'Status'",
        'FROM { ORDERENTRY AS OE',
        'JOIN ORDER AS O ON {OE:ORDER}={O:PK}',
        'JOIN ORDERSTATUS AS OS ON {O:STATUS}={OS:PK}',
        'LEFT JOIN BASESTORE AS BS ON {O:STORE}={BS:PK}',
        '}',
        "WHERE {O:DATE} >= '2022-05-15'",
      ].join('\n'),
    );
    expect(parsed.joins.map((j) => `${j.from} to ${j.to}: ${j.on}`).sort()).toEqual([
      'ORDER to BASESTORE: {O:STORE}={BS:PK}',
      'ORDER to ORDERSTATUS: {O:STATUS}={OS:PK}',
      'ORDERENTRY to ORDER: {OE:ORDER}={O:PK}',
    ]);
  });

  it('keeps two ways of joining the same pair apart, and one way written twice together', () => {
    const parsed = parseFlexLibrary(
      [
        'SELECT {O:CODE} FROM { ORDER AS O JOIN ADDRESS AS BA ON {O:PAYMENTADDRESS}={BA:PK} JOIN ADDRESS AS DA ON {O:DELIVERYADDRESS}={DA:PK} }',
        '',
        'SELECT {o:code} FROM {Order AS o JOIN Address AS a ON {o:deliveryaddress} = {a:pk}}',
      ].join('\n'),
    );
    expect(parsed.joins.map((j) => `${j.on} x${j.uses}`).sort()).toEqual([
      '{O:DELIVERYADDRESS}={DA:PK} x2',
      '{O:PAYMENTADDRESS}={BA:PK} x1',
    ]);
  });

  it('does not make a type out of a column heading', () => {
    // `END AS Total` in a select list was read as a type called END.
    const parsed = parseFlexLibrary(
      "SELECT {o:code}, CASE WHEN {o:totalprice} > 100 THEN 'big' END AS Size FROM {Order AS o}",
    );
    expect(parsed.types.map((t) => t.type)).toEqual(['Order']);
  });

  it('leaves nothing of the formatting on a condition', () => {
    for (const join of library.joins) {
      expect(join.on, `${join.from} to ${join.to}`).not.toContain('`');
      expect((join.on.match(/\{/g) ?? []).length, join.on).toBe((join.on.match(/\}/g) ?? []).length);
    }
    expect(library.types.map((t) => t.type.toLowerCase())).not.toEqual(expect.arrayContaining(['end']));
  });

  it('knows both addresses an order joins to', () => {
    const ons = library.joins
      .filter((j) => j.from.toLowerCase() === 'order' && j.to.toLowerCase() === 'address')
      .map((j) => j.on.toLowerCase());
    expect(ons.some((on) => on.includes('deliveryaddress'))).toBe(true);
    expect(ons.some((on) => on.includes('paymentaddress'))).toBe(true);
  });
});

