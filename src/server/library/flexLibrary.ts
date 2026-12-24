/**
 * What the app knows about querying SAP Commerce: read out of WOSG's own
 * query library, not written by hand.
 *
 * `docs/wosg-flexisearch-queries.md` is 82 queries the team has actually run in
 * the backoffice console. Parsed, it gives the item types they query, the
 * fields they name on each, and which types they join to which - which is the
 * whole evidence base for checking a generated query, exactly as the 109 load
 * sheets are for a generated ImpEx.
 *
 * Aliases are resolved inside the query that declares them. Resolving them
 * across the file put `{o:code}` on PriceRow because some other query had
 * aliased something else to `o`, and a catalogue built that way would call a
 * good field unknown and a bad one fine.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface FlexTypeKnowledge {
  type: string;
  /** Field names as WOSG spell them, one canonical casing each. */
  fields: string[];
  /** How often the type is queried, for ordering and for the prompt. */
  uses: number;
}

export interface FlexJoinKnowledge {
  /** The type the condition joins from, read out of the condition itself. */
  from: string;
  to: string;
  /** The condition as they write it, for the prompt to copy. */
  on: string;
  uses: number;
}

export interface FlexLibrary {
  types: FlexTypeKnowledge[];
  joins: FlexJoinKnowledge[];
  /** Their notes about enum PKs, kept as prose for the prompt. */
  notes: string[];
}

/**
 * Beside the compiled code, put there by `copy-assets.mjs`, with the copy in
 * `docs/` as the fallback so the tests and a ts-node run read the same file.
 * Reaching out of `dist/` at runtime is how a server works locally and 500s
 * on a deployment.
 */
function sourceFile(): string {
  const beside = fileURLToPath(new URL('./wosg-flexisearch-queries.md', import.meta.url));
  if (existsSync(beside)) return beside;
  return fileURLToPath(new URL('../../../docs/wosg-flexisearch-queries.md', import.meta.url));
}

/** The markdown has escaped angle brackets and inline links from the export. */
function clean(raw: string): string {
  return raw.replace(/\\([<>|_*])/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
}

/**
 * One query is a line-initial SELECT and everything up to the next one.
 *
 * Not blank-line separated: the export they came from put a blank line between
 * almost every line, so a query's own FROM and WHERE sit in different
 * paragraphs. Splitting on blank lines gave 82 fragments that each began with
 * SELECT and carried no FROM, so no alias resolved and the catalogue came out
 * nearly empty.
 */
function queryBlocks(text: string): string[] {
  return text
    .split(/\n(?=\s*select\b)/i)
    .map((block) => block.trim())
    .filter((block) => /^select\b/i.test(block));
}

/**
 * What sits between the braces of each `FROM { ... }` in a query, subselects
 * included.
 *
 * Types are declared here and nowhere else. Looking for `X AS y` across the
 * whole query made a type of every `END AS total` in a select list - "END"
 * was in the catalogue twice - and made every join in a query a join to its
 * first type, wherever it actually joined.
 */
function fromBlocks(block: string): string[] {
  const spans: string[] = [];
  for (const m of block.matchAll(/\bFROM\s*\{/gi)) {
    const start = m.index + m[0].length;
    let depth = 1;
    let at = start;
    for (; at < block.length && depth > 0; at++) {
      if (block[at] === '{') depth++;
      else if (block[at] === '}') depth--;
    }
    // Never closed in the saved copy, which a few are: take what there is.
    spans.push(block.slice(start, depth === 0 ? at - 1 : block.length));
  }
  return spans;
}

/** A join condition as they wrote it, less what the formatting left on it. */
function tidyOn(raw: string): string {
  let on = raw.replace(/`/g, '').replace(/\s+/g, ' ').trim();
  const count = (text: string, mark: string): number => text.split(mark).length - 1;
  // A closing brace too many is the end of the FROM block, caught with it.
  while (on.endsWith('}') && count(on, '}') > count(on, '{')) on = on.slice(0, -1).trim();
  return on;
}

const NAME = '[A-Za-z][A-Za-z0-9_]*';

export function parseFlexLibrary(raw: string): FlexLibrary {
  const text = clean(raw);
  const types = new Map<string, { type: string; fields: Map<string, string>; uses: number }>();
  const joins = new Map<string, FlexJoinKnowledge>();

  for (const block of queryBlocks(text)) {
    const spans = fromBlocks(block).map((span) =>
      // LEFT, INNER and the rest say how to join, not what to; one word to look for.
      span.replace(/\b(?:LEFT|RIGHT|INNER|FULL)\s+(?:OUTER\s+)?JOIN\b/gi, 'JOIN'),
    );

    // Aliases belong to this query alone. The type a FROM opens with, and each
    // type joined to it; a query with no alias at all still names its type.
    const alias = new Map<string, string>();
    for (const span of spans) {
      const opening = new RegExp(`^\\s*(${NAME})(?:\\s+AS\\s+(${NAME}))?`, 'i').exec(span);
      if (opening && !/^select$/i.test(opening[1]!)) alias.set((opening[2] ?? '').toLowerCase(), opening[1]!);
      for (const m of span.matchAll(new RegExp(`\\bJOIN\\s+(${NAME})(?:\\s+AS\\s+(${NAME}))?`, 'gi'))) {
        alias.set((m[2] ?? '').toLowerCase(), m[1]!);
      }
    }

    const seen = new Set<string>();
    for (const [, type] of alias) {
      const key = type.toLowerCase();
      if (!types.has(key)) types.set(key, { type, fields: new Map(), uses: 0 });
      if (!seen.has(key)) {
        types.get(key)!.uses += 1;
        seen.add(key);
      }
    }

    for (const m of block.matchAll(/\{\s*([A-Za-z][A-Za-z0-9_]*)?\s*[:.]?\s*([A-Za-z][A-Za-z0-9_]*)\s*\}/g)) {
      const owner = alias.get((m[1] ?? '').toLowerCase());
      const field = m[2]!;
      // `AS`, `ON` and the like turn up inside braces in their formatting.
      if (!owner || /^(as|on|and|or|not|null|is|from|where)$/i.test(field)) continue;
      // `FROM {Product}` is the type in braces, not a field of that name on it.
      if (m[1] === undefined && seen.has(field.toLowerCase())) continue;
      const entry = types.get(owner.toLowerCase());
      if (!entry) continue;
      // First spelling wins, so a field is offered as it is usually written.
      if (!entry.fields.has(field.toLowerCase())) entry.fields.set(field.toLowerCase(), field);
    }

    // A join runs to the next one, or to the end of its FROM. What it joins
    // *to* is read from its own condition - `ON {O:STATUS}={OS:PK}` joins
    // OrderStatus to Order whichever type the query happens to start from. It
    // used to be put down as a join from the first type in the query, so more
    // than half the list named a pair the condition was not about.
    const seenAt = new Set<string>();
    for (const span of spans) {
      const pattern = new RegExp(
        `\\bJOIN\\s+(${NAME})(?:\\s+AS\\s+(${NAME}))?\\s+ON\\s+([\\s\\S]+?)(?=\\bJOIN\\b|\\bWHERE\\b|\\bGROUP\\s+BY\\b|\\bORDER\\s+BY\\b|$)`,
        'gi',
      );
      for (const m of span.matchAll(pattern)) {
        const toType = m[1]!;
        const toAlias = (m[2] ?? '').toLowerCase();
        const on = tidyOn(m[3]!);
        // A subselect's own FROM is a span of its own as well as part of the
        // one around it, so the same join can be met twice.
        const occurrence = `${toType}|${toAlias}|${on}`.toLowerCase();
        if (seenAt.has(occurrence)) continue;
        seenAt.add(occurrence);

        const others = [...on.matchAll(new RegExp(`\\{\\s*(${NAME})\\s*[:.]`, 'g'))]
          .map((reference) => reference[1]!.toLowerCase())
          .filter((name) => name !== toAlias);
        const fromAlias = others.find((name) => alias.has(name));
        // Nothing in the condition says what it joins to: left out, not guessed.
        const fromType = fromAlias !== undefined ? alias.get(fromAlias) : undefined;
        if (!fromType) continue;

        // Two types can be joined more than one way - an order to its delivery
        // address and to its payment address - so a join is the pair and what
        // the condition is about, with the aliases read as the types they
        // stand for: `{O:STORE}={BS:PK}` and `{o:store} = {b:pk}` are one join.
        const about = on
          .replace(new RegExp(`\\{\\s*(${NAME})\\s*[:.]`, 'g'), (whole, name: string) => {
            const type = name.toLowerCase() === toAlias ? toType : alias.get(name.toLowerCase());
            return type ? `{${type}:` : whole;
          })
          .replace(/\s+/g, '')
          .toLowerCase();
        const key = `${fromType.toLowerCase()}->${toType.toLowerCase()}|${about}`;
        const existing = joins.get(key);
        if (existing) existing.uses += 1;
        else joins.set(key, { from: fromType, to: toType, on, uses: 1 });
      }
    }
  }

  // Their own notes on the PKs that stand for enum values.
  const notes = [...text.matchAll(/^([0-9]{10,}\s*=\s*.+)$/gm)].map((m) => m[1]!.trim());

  return {
    types: [...types.values()]
      .map((t) => ({ type: t.type, fields: [...t.fields.values()].sort(), uses: t.uses }))
      .sort((a, b) => b.uses - a.uses || a.type.localeCompare(b.type)),
    joins: [...joins.values()].sort((a, b) => b.uses - a.uses),
    notes: [...new Set(notes)],
  };
}

let cached: FlexLibrary | undefined;
export function flexLibrary(): FlexLibrary {
  cached ??= parseFlexLibrary(readFileSync(sourceFile(), 'utf8'));
  return cached;
}
