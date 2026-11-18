import { useEffect, useMemo, useRef, useState } from 'react';
import {
  downloadPackage,
  fetchAttributes,
  fetchItemTypes,
  fetchModes,
  fetchPreview,
  saveToRepository,
  type AttributeView,
  type ItemType,
  type Preview,
  type Resolution,
  type SheetRequest,
} from './api.js';
import { ChosenFields } from './ChosenFields.js';
import { DescribeBox } from './DescribeBox.js';
import { ExportPanel, parseCodes, type ExportSelection } from './ExportPanel.js';
import { FieldPicker, type ChosenField } from './FieldPicker.js';
import { NextSteps } from './NextSteps.js';
import { SheetPreview } from './SheetPreview.js';
import { csvCell } from '../shared/csv.js';
import { alignPastedRows, fillKeys, parseCodeList } from '../shared/paste.js';

/**
 * Both ways of getting data in are supported (§6.2): download the empty CSV
 * template and fill it in outside the app, or paste the rows here and get a
 * populated zip. Pasting is where the validation earns its keep, because the
 * app can then check the values against the columns before packaging.
 */
type DataSource = 'template' | 'paste';

/** Load data in, or pull it out (§6.5). The same fields, a different question about rows. */
type Direction = 'import' | 'export';

/**
 * Rows as the text the paste box holds: tab-separated, the way Excel pastes.
 *
 * Quoted where a cell needs it. Joining on a bare tab was right until a cell
 * held a tab or a line break of its own - a product description, say - and
 * then the row came back out of the box as two rows, or one column wider.
 */
function rowsAsText(rows: string[][]): string {
  return rows.map((row) => row.map((cell) => csvCell(cell, '\t')).join('\t')).join('\n');
}

export function App({ reuse }: { reuse?: { request: SheetRequest; nonce: number } | null } = {}): JSX.Element {
  const [itemTypes, setItemTypes] = useState<ItemType[]>([]);
  const [itemType, setItemType] = useState('Product');
  const [attributes, setAttributes] = useState<AttributeView[]>([]);
  const [chosen, setChosen] = useState<ChosenField[]>([]);
  const [codeList, setCodeList] = useState('');
  /*
   * Where to carry somebody once a stage is behind them. Only on the two
   * moments where the next thing is off screen - the description filling the
   * form in, and the first field being ticked - because a page that moves
   * under you while you are working is worse than one that does not move.
   */
  const columnsRef = useRef<HTMLDivElement>(null);
  const reviewRef = useRef<HTMLDivElement>(null);
  const hadFields = useRef(false);
  const [name, setName] = useState('');
  const [dataSource, setDataSource] = useState<DataSource>('template');
  const [pasted, setPasted] = useState('');
  const [direction, setDirection] = useState<Direction>('import');
  const [selection, setSelection] = useState<ExportSelection>({ kind: 'skuList', codes: [], pattern: '%' });
  const [codesText, setCodesText] = useState('');

  const [describeEnabled, setDescribeEnabled] = useState(false);
  /** The user has said they checked the unverified attributes exist in SAP Commerce. */
  const [confirmedUnverified, setConfirmedUnverified] = useState(false);
  const [saveNote, setSaveNote] = useState('');
  const [saveImported, setSaveImported] = useState(false);
  const [saved, setSaved] = useState<{ learned: string[] } | null>(null);
  const [downloaded, setDownloaded] = useState(false);

  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  useEffect(() => {
    fetchItemTypes()
      .then(setItemTypes)
      .catch((err: Error) => setError(err.message));
    fetchModes()
      .then((modes) => setDescribeEnabled(modes.describe))
      .catch(() => setDescribeEnabled(false));
  }, []);

  // Only fetches. Clearing the ticked fields belongs to the thing that changed
  // the item type, because a resolution changes both at once.
  useEffect(() => {
    fetchAttributes(itemType)
      .then(setAttributes)
      .catch((err: Error) => setError(err.message));
  }, [itemType]);

  /**
   * A described load sheet lands in the picker rather than going straight to a
   * download: same fields, same order, same shapes, all of it adjustable, and
   * the same generator behind it.
   */
  function applyRequest(request: SheetRequest): void {
    setItemType(request.itemType);
    setChosen(request.fields.map((field) => ({ name: field.name, ...(field.variant ? { variant: field.variant } : {}) })));
    setName(request.name);
    setConfirmedUnverified(false);
    setSaved(null);
    setDownloaded(false);
    if (request.rows && request.rows.length > 0) {
      // Rows the description carried are shown as text, so they can be checked
      // and corrected like any other paste.
      setDataSource('paste');
      setPasted(rowsAsText(request.rows));
    } else {
      // Opening another sheet replaces this one; rows left over from the last
      // would be loaded against columns they were never pasted for.
      setDataSource('template');
      setPasted('');
    }
    setCodeList('');
    if (request.direction === 'export' && request.export) {
      setDirection('export');
      setSelection(request.export);
      setCodesText((request.export.codes ?? []).join('\n'));
    } else {
      setDirection('import');
    }
  }

  function applyResolution(resolution: Resolution): void {
    if (resolution.request) {
      applyRequest(resolution.request);
      // The description has filled the steps in; the useful thing is now the
      // sheet it produced, which is below the fold.
      window.setTimeout(() => reviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
    }
  }

  // Reusing something from the history loads what was asked for, not the files
  // it produced - so it regenerates against today's library (§6.7).
  // Keyed on the count rather than the content: the page now stays mounted, so
  // opening the same entry a second time has to apply it a second time.
  const reuseNonce = reuse?.nonce ?? 0;
  useEffect(() => {
    if (reuse) {
      applyRequest(reuse.request);
      window.scrollTo({ top: 0 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reuseNonce]);

  /**
   * The columns a paste has to line up with, taken from the last preview - the
   * generator adds the key, and how many columns that is depends on the item
   * type. The trailing macro columns come off the end: `$catalogVersion` is
   * blank in every WOSG CSV and the generator fills it in, so asking somebody
   * to paste an empty column for it would just be a way to get it wrong.
   */
  const labels = useMemo(() => {
    if (!preview?.columns) {
      const byName = new Map(attributes.map((a) => [a.attribute, a]));
      return chosen.map((field) => byName.get(field.name)?.label ?? field.name);
    }
    const columns = [...preview.columns];
    while (columns.length > 0 && columns[columns.length - 1]!.role === 'macro') columns.pop();
    return columns.map((column) => column.label);
  }, [preview, attributes, chosen]);

  /** Which shape each ticked attribute is being written in, for the picker's radio buttons. */
  const inUse = useMemo(
    () => new Map((preview?.columns ?? []).map((column) => [column.attribute, column.expression])),
    [preview],
  );

  useEffect(() => {
    if (selection.kind === 'skuList') setSelection((current) => ({ ...current, codes: parseCodes(codesText) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codesText, selection.kind]);

  const aligned = useMemo(
    () => (dataSource === 'paste' && pasted.trim() ? alignPastedRows(pasted, labels) : null),
    [dataSource, pasted, labels],
  );

  const sheetName = name.trim() || defaultName(itemType, chosen);

  /**
   * The request, keyed on its own content.
   *
   * The preview effect runs whenever this object changes identity, and the
   * paste alignment reads its column labels from the last preview - so a memo
   * over the dependency objects feeds back on itself: every preview produces a
   * fresh `labels` array, a fresh request, and another preview, for ever.
   * Rebuilding from a JSON key means the identity changes only when the sheet
   * really does.
   */
  const requestKey = JSON.stringify({
    name: sheetName,
    itemType,
    fields: chosen,
    rows: direction === 'import' ? (aligned?.rows ?? []) : [],
    direction,
    export: direction === 'export' ? selection : null,
  });
  const request = useMemo<SheetRequest | null>(() => {
    if (chosen.length === 0) return null;
    const parsed = JSON.parse(requestKey) as SheetRequest & { rows: string[][]; export: ExportSelection | null };
    return {
      name: parsed.name,
      itemType: parsed.itemType,
      fields: parsed.fields,
      ...(parsed.rows.length > 0 ? { rows: parsed.rows } : {}),
      ...(parsed.export ? { direction: 'export' as const, export: parsed.export } : {}),
    };
  }, [requestKey, chosen.length]);

  /*
   * A sheet with values written down every row and no keys at all is one
   * waiting to be told which records it applies to - the state the describe
   * box leaves "add Goldsmiths to display on site for 10 SKUs" in. The
   * validator works this out the same way, from the rows rather than a flag.
   */
  const keyLabel = preview?.columns?.find((column) => column.role === 'key')?.label ?? 'SKU';
  const awaitingKeys =
    direction === 'import' &&
    (aligned?.rows.length ?? 0) > 0 &&
    (aligned?.rows ?? []).every((row) => (row[0] ?? '').trim() === '');

  /*
   * Which steps are behind you. Shown rather than enforced: the order is real -
   * you cannot name columns before choosing fields - but somebody who wants to
   * jump back and change the item type should not have to undo four steps to
   * do it. A tick is guidance; a lock would be an obstruction.
   */
  const picked = chosen.length > 0;
  const done: Record<number, boolean> = {
    // Both of these have a real answer from the moment the page opens, so they
    // are done. Everything after them waits on a field being ticked: a name
    // and a row source are only answers to a sheet that exists, and ticking
    // them earlier made the page claim progress nobody had made.
    1: true,
    2: itemType !== '',
    3: picked,
    4: picked,
    5: picked && (name.trim() !== '' || sheetName.trim() !== ''),
    6: picked && (direction === 'export' ? codesText.trim() !== '' || selection.kind !== 'skuList' : true),
    7: downloaded,
  };

  useEffect(() => {
    const has = chosen.length > 0;
    if (has && !hadFields.current) columnsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    hadFields.current = has;
  }, [chosen.length]);

  const unverified = preview?.unverified ?? [];

  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!request) {
      setPreview(null);
      return;
    }
    setPending(true);
    setRefusal(null);
    setConfirmedUnverified(false);
    setDownloaded(false);
    // A different sheet is a sheet that has not been saved. Left set, the save
    // box stayed hidden for whatever was built next.
    setSaved(null);
    const controller = new AbortController();
    inFlight.current?.abort();
    inFlight.current = controller;
    const timer = setTimeout(() => {
      fetchPreview(request, controller.signal)
        .then((result) => {
          setPreview(result);
          setError(null);
        })
        .catch((err: Error) => {
          if (err.name !== 'AbortError') setError(err.message);
        })
        .finally(() => {
          if (!controller.signal.aborted) setPending(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [request]);

  async function onDownload(): Promise<void> {
    if (!request) return;
    setDownloading(true);
    setRefusal(null);
    try {
      const refused = await downloadPackage({ ...request, confirmedUnverified });
      if (refused) setRefusal(refused.error);
      else setDownloaded(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDownloading(false);
    }
  }

  /**
   * Putting the sheet on the repository shelf. Saving keeps it for reuse;
   * ticking that it imported cleanly additionally makes it evidence - which is
   * what stops an attribute it carries being flagged next time.
   */
  async function onSave(): Promise<void> {
    if (!request) return;
    setError(null);
    try {
      const result = await saveToRepository({
        request,
        ...(saveNote.trim() ? { description: saveNote.trim() } : {}),
        imported: saveImported,
      });
      setSaved({ learned: result.learned });
      setSaveNote('');
      fetchAttributes(itemType).then(setAttributes).catch(() => undefined);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <h1>Build a load sheet</h1>
        <p>
          The app writes the ImpEx script and its matching CSV the way the team already writes them. Uploading into HAC
          stays your step.
        </p>
      </div>

      {/*
        * Two ways to the same place, and they are not equal: describing it is
        * quicker and is what most people will use, so it comes first and is
        * marked as the way to start. The steps below are the same
        * specification either way - describing fills them in, and everything
        * stays adjustable - which is why this is one page with a divider
        * rather than two tabs that would hide the result of the first.
        */}
      {describeEnabled ? (
        <section className="card route-primary">
          <span className="route-badge">The quick way</span>
          <h2 className="route-head">Say what you need</h2>
          <p className="route-lead">
            Describe the load sheet in your own words and Claude fills in every step below. Nothing is generated until
            you have seen it, and you can change any of it.
          </p>
          <DescribeBox enabled={describeEnabled} onResolved={applyResolution} />
        </section>
      ) : null}

      {describeEnabled ? (
        <div className="route-divider">
          <span>or set it up yourself</span>
        </div>
      ) : null}

      <div className="columns">
        <section className="card">
          <h2 className="step" style={{ marginTop: 0 }}>
            <span className={done[1] ? 'step-number is-done' : 'step-number'}>{done[1] ? '✓' : '1'}</span> What are you doing?
          </h2>
          <div className="choices">
            <label>
              <input type="radio" checked={direction === 'import'} onChange={() => setDirection('import')} />
              Loading data into SAP Commerce
            </label>
            <label>
              <input type="radio" checked={direction === 'export'} onChange={() => setDirection('export')} />
              Pulling data out of it
            </label>
          </div>

          <h2 className="step">
            <span className={done[2] ? 'step-number is-done' : 'step-number'}>{done[2] ? '✓' : '2'}</span> What kind of record?
          </h2>
          <label className="stacked">
            Item type
            <select
              value={itemType}
              onChange={(event) => {
                setChosen([]);
                setPreview(null);
                setItemType(event.target.value);
              }}
            >
              {itemTypes.map((type) => (
                <option key={type.itemType} value={type.itemType}>
                  {type.itemType} — {type.attributes} fields, {type.templates} sheets
                </option>
              ))}
            </select>
          </label>

          <h2 className="step">
            <span className={done[3] ? 'step-number is-done' : 'step-number'}>{done[3] ? '✓' : '3'}</span> Which fields?
            <span className="step-hint">the key is added for you</span>
          </h2>
          <FieldPicker attributes={attributes} chosen={chosen} inUse={inUse} onChange={setChosen} />

          {chosen.length > 0 ? (
            <div ref={columnsRef}>
              <h2 className="step">
                <span className={done[4] ? 'step-number is-done' : 'step-number'}>{done[4] ? '✓' : '4'}</span> The columns, in order
              </h2>
              <ChosenFields
                chosen={chosen}
                attributes={attributes}
                columns={preview?.columns ?? null}
                onChange={setChosen}
              />
            </div>
          ) : null}
        </section>

        <section className="card" ref={reviewRef}>
          <h2 className="step" style={{ marginTop: 0 }}>
            <span className={done[5] ? 'step-number is-done' : 'step-number'}>{done[5] ? '✓' : '5'}</span> Name it
          </h2>
          <label className="stacked">
            Load sheet name
            <input
              type="text"
              value={name}
              placeholder={defaultName(itemType, chosen)}
              onChange={(event) => setName(event.target.value)}
            />
          </label>

          <h2 className="step">
            <span className={done[6] ? 'step-number is-done' : 'step-number'}>{done[6] ? '✓' : '6'}</span> {direction === 'export' ? 'Which records to pull' : 'The rows'}
          </h2>
          {direction === 'export' ? (
            <ExportPanel
              selection={selection}
              attributes={attributes}
              onChange={setSelection}
              codesText={codesText}
              onCodesText={setCodesText}
            />
          ) : (
          <div className="choices">
            <label>
              <input
                type="radio"
                checked={dataSource === 'template'}
                onChange={() => setDataSource('template')}
              />
              An empty CSV to fill in outside the app
            </label>
            <label>
              <input type="radio" checked={dataSource === 'paste'} onChange={() => setDataSource('paste')} />
              Paste the rows here
            </label>

          </div>
          )}

          {direction === 'import' && dataSource === 'paste' ? (
            <>
              <textarea
                className="paste"
                value={pasted}
                onChange={(event) => setPasted(event.target.value)}
                placeholder={`Paste from Excel. Columns, in order:\n${labels.join(', ')}`}
                aria-label="Paste rows"
              />
              {aligned ? (
                <p className="muted">
                  {aligned.rows.length} row{aligned.rows.length === 1 ? '' : 's'}.{' '}
                  {aligned.notes.join(' ')}
                  {aligned.ragged > 0
                    ? ` ${aligned.ragged} row${aligned.ragged === 1 ? ' does' : 's do'} not have ${labels.length} columns.`
                    : ''}
                </p>
              ) : null}

              {/*
                * The sheet knows what it is setting and only needs to be told
                * which records. Offered only then, because that is the only
                * time it means anything - and it is most of the work: the
                * alternative is typing the same value down every row by hand.
                */}
              {awaitingKeys ? (
                <div className="fill-keys">
                  <h3>Which {keyLabel}s?</h3>
                  <p className="muted">
                    The values are already filled in. Paste your {keyLabel}s below — one per line — and they go in
                    beside them.
                  </p>
                  <textarea
                    className="paste short"
                    value={codeList}
                    onChange={(event) => setCodeList(event.target.value)}
                    placeholder={'17331268\n17331097\n17331228'}
                    aria-label={`Paste ${keyLabel}s`}
                  />
                  <button
                    type="button"
                    disabled={parseCodeList(codeList).length === 0}
                    onClick={() => {
                      const filled = fillKeys(aligned?.rows ?? [], parseCodeList(codeList));
                      setPasted(rowsAsText(filled));
                      setCodeList('');
                    }}
                  >
                    Put {parseCodeList(codeList).length > 0 ? `${parseCodeList(codeList).length} ` : ''}
                    {keyLabel}
                    {parseCodeList(codeList).length === 1 ? '' : 's'} in
                  </button>
                </div>
              ) : null}
            </>
          ) : null}

          <h2 className="step">
            <span className={done[7] ? 'step-number is-done' : 'step-number'}>{done[7] ? '✓' : '7'}</span> Check it, then take it
          </h2>
          {unverified.length > 0 ? (
            <label className="confirm">
              <input
                type="checkbox"
                checked={confirmedUnverified}
                onChange={(event) => setConfirmedUnverified(event.target.checked)}
              />
              <span>
                I have checked that <strong>{unverified.join(', ')}</strong>{' '}
                {unverified.length === 1 ? 'exists' : 'exist'} in SAP Commerce. The app cannot check this without a live
                connection, and a name that is wrong will fail at import.
              </span>
            </label>
          ) : null}
          {refusal ? <p className="error">{refusal}</p> : null}
          <SheetPreview
            preview={preview}
            pending={pending}
            error={error}
            onDownload={() => void onDownload()}
            downloading={downloading}
            blocked={unverified.length > 0 && !confirmedUnverified}
          />
          {downloaded && preview ? (
            <NextSteps
              impex={preview.impex.content}
              impexFilename={preview.impex.filename}
              csvFilename={preview.csvs[0]?.filename ?? null}
            />
          ) : null}
          {preview && saved === null ? (
            <div className="save-box">
              <h2 className="step" style={{ marginTop: 0 }}>
                Keep it for next time
              </h2>
              <label className="stacked">
                What is this one for? (optional)
                <input
                  type="text"
                  value={saveNote}
                  onChange={(event) => setSaveNote(event.target.value)}
                  placeholder="The one we run every Tuesday"
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={saveImported}
                  onChange={(event) => setSaveImported(event.target.checked)}
                />{' '}
                {direction === 'export' ? 'It has run cleanly in SAP Commerce' : 'It has imported cleanly into SAP Commerce'}
                {unverified.length > 0 ? (
                  <span className="muted">
                    {' '}
                    — which would make {unverified.join(', ')} known, and stop{' '}
                    {unverified.length === 1 ? 'it' : 'them'} being flagged next time.
                  </span>
                ) : null}
              </label>
              <button type="button" onClick={() => void onSave()} disabled={!request}>
                Save to the repository
              </button>
              {downloaded && unverified.length > 0 ? (
                <p className="muted">
                  You have downloaded this one. If it imported, ticking the box above is what teaches the app about{' '}
                  {unverified.join(', ')}.
                </p>
              ) : null}
            </div>
          ) : null}
          {saved !== null ? (
            <p className="muted">
              Saved to the repository.
              {saved.learned.length > 0
                ? ` ${saved.learned.join(', ')} ${saved.learned.length === 1 ? 'is' : 'are'} now known, and offered in the field list.`
                : ''}
            </p>
          ) : null}
        </section>
      </div>
    </div>
  );
}

/**
 * A sensible file name to start from. One field names itself; several are not
 * worth stringing together, because the name ends up in the file names and a
 * long one helps nobody.
 */
function defaultName(itemType: string, chosen: ChosenField[]): string {
  if (chosen.length === 1) return titleCase(chosen[0]!.name);
  return `${itemType} Load Sheet`;
}

function titleCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase())
    .replace(/\s+/g, ' ');
}
