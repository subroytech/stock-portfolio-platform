import { useRef, useState, type FormEvent } from 'react';
import { usePortfolios, usePortfolio, useCreatePortfolioFlex, useChangeFlexTemplate, useRefreshPrices, useSoftDeletePortfolio, useUpdatePortfolio } from '../api/portfolios';
import type { RefreshPricesResult } from '../api/portfolios';
import type { TemplateSummary } from '../api/portfolioTemplates';
import { useFlexQuotaStatus, isAtOrOverLimit } from '../api/flexQuota';
import { ApiError } from '../api/client';
import { describePricesAsOf } from '../lib/format';
import RefreshFailureNotice from '../components/RefreshFailureNotice';
import DownloadCsvButton from '../components/DownloadCsvButton';
import { xlsxFileToCsv } from '../lib/xlsxToCsv';
import FlexTemplatePicker from '../components/FlexTemplatePicker';
import ColumnMappingWizard, { type MappingReadyResult } from '../components/ColumnMappingWizard';
import FlexResolutionBanner from '../components/FlexResolutionBanner';
import QuotaIndicator from '../components/QuotaIndicator';
import KpiCards from '../components/KpiCards';
import AllocationChart, { AllocationModeToggle } from '../components/AllocationChart';
import type { AllocationMode } from '../components/AllocationChart';
import { hasNextSectors } from '../lib/sectorBars';
import PerformanceChart from '../components/PerformanceChart';
import HoldingsTable from '../components/HoldingsTable';
import StockPreviewChart from '../components/StockPreviewChart';
import SoftDeleteConfirm, { TrashIcon } from '../components/SoftDeleteConfirm';

const EXCEL_EXTENSIONS = ['.xls', '.xlsx', '.xlsm'];

type CreateStep = 'closed' | 'picker' | 'wizard' | 'finalize';

// Portfolio Upload - Flex (CLAUDE.md's "Portfolio Upload - Flex" section) - the Flex sub-tab
// (TabShell.tsx, Phase 4). A portfolio's flexTemplateStatus is what tells Legacy and Flex
// portfolios apart within the same tx_portfolios table - this page only ever shows the ones
// created through this flow (flexTemplateStatus !== null).
export default function FlexPortfolioPage() {
  const { data: allPortfolios, isLoading: portfoliosLoading } = usePortfolios();
  const flexPortfolios = allPortfolios?.filter((p) => p.flexTemplateStatus !== null) ?? [];

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewSymbol, setPreviewSymbol] = useState<string | null>(null);
  const [allocationMode, setAllocationMode] = useState<AllocationMode>('todayDollar');

  const [createStep, setCreateStep] = useState<CreateStep>('closed');
  const [selectedTemplate, setSelectedTemplate] = useState<TemplateSummary | null>(null);
  const [wizardResult, setWizardResult] = useState<MappingReadyResult | null>(null);
  const [name, setName] = useState('');
  const [existingFile, setExistingFile] = useState<{ filename: string; content: string } | null>(null);
  const [existingFileError, setExistingFileError] = useState<string | null>(null);
  const existingFileInputRef = useRef<HTMLInputElement>(null);
  const createFlex = useCreatePortfolioFlex();
  const { data: quotaStatus } = useFlexQuotaStatus();
  const atPortfolioLimit = quotaStatus?.flexPortfolios ? isAtOrOverLimit(quotaStatus.flexPortfolios) : false;

  // Keyed by portfolio id, not a single slot — mirrors DashboardPage's resultsByPortfolio
  // pattern. Holds the mapping/preview that just created a Flex-Err portfolio so
  // FlexResolutionBanner can offer a same-session Save Template without re-uploading.
  const [sessionMappingByPortfolio, setSessionMappingByPortfolio] = useState<Record<string, MappingReadyResult>>({});

  const { data: portfolio, isLoading } = usePortfolio(selectedId);
  const refreshPrices = useRefreshPrices(selectedId ?? '');
  const changeTemplate = useChangeFlexTemplate(selectedId ?? '');
  const [resultsByPortfolio, setResultsByPortfolio] = useState<Record<string, RefreshPricesResult>>({});
  const refreshResult = selectedId ? resultsByPortfolio[selectedId] : undefined;
  const [reuploadFile, setReuploadFile] = useState<{ filename: string; content: string } | null>(null);
  const reuploadInputRef = useRef<HTMLInputElement>(null);
  const [changingTemplate, setChangingTemplate] = useState(false);

  // Rename (pencil) and owner Delete (trash) on a Flex portfolio pill - the same lifecycle as the
  // Legacy Dashboard's selector. Delete is a soft delete for every Flex portfolio, including one
  // still in Flex-Err. The resolution banner's own Delete stays a hard delete (lifecycle abort).
  const updatePortfolio = useUpdatePortfolio();
  const softDeletePortfolio = useSoftDeletePortfolio();
  const [editingFlexId, setEditingFlexId] = useState<string | null>(null);
  const [editFlexName, setEditFlexName] = useState('');
  const [confirmFlexDeleteId, setConfirmFlexDeleteId] = useState<string | null>(null);

  async function handleFlexRename(e: FormEvent) {
    e.preventDefault();
    if (!editingFlexId || !editFlexName.trim()) return;
    await updatePortfolio.mutateAsync({ id: editingFlexId, name: editFlexName.trim() });
    setEditingFlexId(null);
  }

  async function handleFlexSoftDelete(id: string) {
    await softDeletePortfolio.mutateAsync(id);
    const remaining = flexPortfolios.filter((p) => p.id !== id);
    setConfirmFlexDeleteId(null);
    setEditingFlexId(null);
    if (selectedId === id) setSelectedId(remaining[0]?.id ?? null);
    setSessionMappingByPortfolio((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  function resetCreateFlow() {
    setCreateStep('closed');
    setSelectedTemplate(null);
    setWizardResult(null);
    setName('');
    setExistingFile(null);
    setExistingFileError(null);
  }

  async function handleExistingFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setExistingFileError(null);
    try {
      const isExcel = EXCEL_EXTENSIONS.some((ext) => file.name.toLowerCase().endsWith(ext));
      const content = isExcel ? await xlsxFileToCsv(file) : await file.text();
      setExistingFile({ filename: file.name, content });
    } catch (err) {
      setExistingFileError(err instanceof Error ? err.message : 'Could not read the file.');
    } finally {
      if (existingFileInputRef.current) existingFileInputRef.current.value = '';
    }
  }

  async function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;

    const result = selectedTemplate
      ? existingFile && await createFlex.mutateAsync({ name: name.trim(), uploadTemplateId: selectedTemplate.id, filename: existingFile.filename, content: existingFile.content })
      : wizardResult && await createFlex.mutateAsync({
          name: name.trim(),
          columnMapping: wizardResult.columnMapping,
          filename: wizardResult.filename,
          content: wizardResult.content,
          headerRowIndex: wizardResult.headerRowIndex,
          dataStartColumnIndex: wizardResult.dataStartColumnIndex,
          footerMarkerColumnIndex: wizardResult.footerMarkerColumnIndex ?? undefined,
          footerMarkerText: wizardResult.footerMarkerText ?? undefined,
          cashConfig: wizardResult.cashConfig ?? undefined,
        });

    if (!result) return;
    if (wizardResult) {
      setSessionMappingByPortfolio((prev) => ({ ...prev, [result.portfolio.id]: wizardResult }));
    }
    setSelectedId(result.portfolio.id);
    resetCreateFlow();
  }

  async function handleReupload() {
    if (!selectedId || !portfolio || !reuploadFile || !portfolio.uploadTemplateId) return;
    await changeTemplate.mutateAsync({ uploadTemplateId: portfolio.uploadTemplateId, filename: reuploadFile.filename, content: reuploadFile.content });
    setReuploadFile(null);
  }

  async function handleReuploadFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const isExcel = EXCEL_EXTENSIONS.some((ext) => file.name.toLowerCase().endsWith(ext));
    const content = isExcel ? await xlsxFileToCsv(file) : await file.text();
    setReuploadFile({ filename: file.name, content });
    if (reuploadInputRef.current) reuploadInputRef.current.value = '';
  }

  // "Change Template" — rebinds this portfolio to a brand-new mapping (as opposed to
  // handleReupload, which always reuses the current template). Requires re-running the
  // grid/mapping wizard and a successful Inspect Data pass before rebinding, same "prove
  // it against real parsing first" rule as creating a new mapping from scratch.
  async function handleChangeTemplateReady(result: MappingReadyResult) {
    if (!selectedId) return;
    await changeTemplate.mutateAsync({
      columnMapping: result.columnMapping,
      headerRowIndex: result.headerRowIndex,
      dataStartColumnIndex: result.dataStartColumnIndex,
      footerMarkerColumnIndex: result.footerMarkerColumnIndex ?? undefined,
      footerMarkerText: result.footerMarkerText ?? undefined,
      cashConfig: result.cashConfig ?? undefined,
      filename: result.filename,
      content: result.content,
    });
    setChangingTemplate(false);
  }

  const handleRefresh = () => {
    if (!selectedId) return;
    const portfolioId = selectedId;
    refreshPrices.mutate(undefined, {
      onSuccess: (result) => setResultsByPortfolio((prev) => ({ ...prev, [portfolioId]: result })),
    });
  };

  const pricesAsOf = portfolio ? describePricesAsOf(portfolio.holdings.map((h) => h.priceUpdatedAt)) : null;

  return (
    <>
      <main className="flex flex-col gap-6 p-4 sm:p-6">
        <RefreshFailureNotice failures={refreshResult?.failures} attempted={refreshResult?.symbolsAttempted} portfolioLabel={portfolio?.name ?? ''} />
        {/* Choose File / Change Template / Refresh Prices sit to the right of the portfolio
            pills on the same row (not their own full-width card below it) - deliberately
            compact, per explicit direction, since that card was taking up too much vertical
            space on its own. */}
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
          <div className="flex flex-wrap items-center gap-2">
            {portfoliosLoading && <p className="text-sm text-text-secondary">Loading portfolios…</p>}
            {flexPortfolios.map((p) => (
              editingFlexId === p.id ? (
                <form key={p.id} onSubmit={handleFlexRename} className="flex items-center gap-1" data-testid={`flex-portfolio-edit-${p.id}`}>
                  <input
                    autoFocus
                    value={editFlexName}
                    onChange={(e) => setEditFlexName(e.target.value)}
                    className="rounded-btn border border-border bg-bg-primary px-2 py-1.5 text-sm text-text-primary"
                  />
                  <button type="submit" disabled={updatePortfolio.isPending} className="rounded-btn bg-accent px-2 py-1.5 text-sm text-white hover:bg-accent-hover">
                    Save
                  </button>
                  <button type="button" onClick={() => setEditingFlexId(null)} className="text-sm text-text-secondary hover:underline">
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmFlexDeleteId(p.id)}
                    aria-label={`Delete ${p.name}`}
                    title="Delete portfolio"
                    data-testid={`delete-flex-portfolio-${p.id}`}
                    className="rounded-btn border border-danger/40 px-2 py-1.5 text-danger hover:bg-danger/10"
                  >
                    <TrashIcon />
                  </button>
                  {updatePortfolio.isError && updatePortfolio.variables?.id === p.id && (
                    <span className="text-xs text-danger">
                      {updatePortfolio.error instanceof ApiError ? updatePortfolio.error.message : 'Could not rename.'}
                    </span>
                  )}
                </form>
              ) : (
                <span
                  key={p.id}
                  className={`group flex items-center gap-1 rounded-btn px-1 text-sm transition-colors ${
                    p.id === selectedId ? 'bg-accent text-white' : 'border border-border text-text-secondary hover:bg-bg-primary'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedId(p.id)}
                    data-testid={`flex-portfolio-pill-${p.id}`}
                    className="flex items-center gap-1 px-2 py-1.5"
                  >
                    {p.name}
                    {p.flexTemplateStatus === 'Flex-Err' && <span title="Needs attention" className="text-warning">⚠</span>}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setEditingFlexId(p.id); setEditFlexName(p.name); }}
                    aria-label={`Rename ${p.name}`}
                    className={`px-1.5 py-1.5 opacity-60 hover:opacity-100 ${p.id === selectedId ? 'text-white' : 'text-text-secondary'}`}
                  >
                    ✎
                  </button>
                </span>
              )
            ))}
            {confirmFlexDeleteId && (() => {
              const target = flexPortfolios.find((p) => p.id === confirmFlexDeleteId);
              if (!target) return null;
              return (
                <SoftDeleteConfirm
                  name={target.name}
                  isPending={softDeletePortfolio.isPending}
                  errorMessage={softDeletePortfolio.isError
                    ? (softDeletePortfolio.error instanceof ApiError ? softDeletePortfolio.error.message : 'Could not delete the portfolio.')
                    : null}
                  onConfirm={() => handleFlexSoftDelete(target.id)}
                  onCancel={() => setConfirmFlexDeleteId(null)}
                />
              );
            })()}
            <button
              type="button"
              onClick={() => { setSelectedId(null); setCreateStep('picker'); }}
              data-testid="flex-new-portfolio-button"
              className="rounded-btn border border-dashed border-border px-3 py-1.5 text-sm text-text-secondary hover:bg-bg-primary"
            >
              + New Flex Portfolio
            </button>
            {quotaStatus?.flexPortfolios && (
              <QuotaIndicator label="Flex portfolios" metric={quotaStatus.flexPortfolios} testId="flex-quota-portfolios" />
            )}
          </div>

          {selectedId && portfolio && (
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={reuploadInputRef}
                  type="file"
                  accept=".csv,.txt,.xls,.xlsx,.xlsm"
                  onChange={handleReuploadFileChange}
                  data-testid="flex-reupload-file-input"
                  className="block text-sm text-text-secondary file:mr-3 file:rounded-btn file:border-0 file:bg-accent file:px-3 file:py-1.5 file:text-white file:hover:bg-accent-hover"
                />
                {reuploadFile && portfolio.uploadTemplateId && (
                  <button
                    type="button"
                    onClick={handleReupload}
                    disabled={changeTemplate.isPending}
                    data-testid="flex-reupload-submit"
                    className="rounded-btn bg-accent px-3 py-1.5 text-sm text-white hover:bg-accent-hover disabled:opacity-60"
                  >
                    {changeTemplate.isPending ? 'Uploading…' : `Upload "${reuploadFile.filename}" (current template)`}
                  </button>
                )}
                {portfolio.flexTemplateStatus === 'Flex' && !changingTemplate && (
                  <button
                    type="button"
                    onClick={() => setChangingTemplate(true)}
                    data-testid="flex-change-template-button"
                    className="rounded-btn border border-border px-3 py-1.5 text-sm text-text-secondary hover:bg-bg-primary"
                  >
                    Change Template
                  </button>
                )}
                {changeTemplate.isError && (
                  <p className="text-sm text-danger">
                    {changeTemplate.error instanceof ApiError ? changeTemplate.error.message : 'Upload failed.'}
                  </p>
                )}
              </div>
              <DownloadCsvButton path={`/portfolios/${selectedId}/export.csv`} fileLabel={portfolio.name} />
              <div className="flex flex-col items-end gap-1">
                <button
                  type="button"
                  onClick={handleRefresh}
                  disabled={refreshPrices.isPending}
                  className="rounded-btn bg-accent px-3 py-1.5 text-sm text-white transition-colors hover:bg-accent-hover disabled:opacity-60"
                >
                  {refreshPrices.isPending ? 'Refreshing…' : 'Refresh Prices'}
                </button>
                {pricesAsOf && (
                  <p className="text-xs text-text-muted">
                    Prices as of {pricesAsOf.label}
                    {pricesAsOf.notUpdated > 0 && <span className="text-warning"> · {pricesAsOf.notUpdated} of {pricesAsOf.total} not updated</span>}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {createStep !== 'closed' && (
          <div className="rounded-card bg-bg-card p-4 shadow-card">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-text-primary">Create New Portfolio — Flex</h2>
              <button type="button" onClick={resetCreateFlow} className="text-sm text-text-secondary hover:underline">
                Cancel
              </button>
            </div>

            {createStep === 'picker' && (
              <FlexTemplatePicker
                onSelectExisting={(t) => { setSelectedTemplate(t); setCreateStep('finalize'); }}
                onCreateNew={() => setCreateStep('wizard')}
              />
            )}

            {createStep === 'wizard' && (
              <ColumnMappingWizard
                onReady={(result) => { setWizardResult(result); setCreateStep('finalize'); }}
                onCancel={() => setCreateStep('picker')}
              />
            )}

            {createStep === 'finalize' && (
              <form onSubmit={handleCreateSubmit} className="flex flex-col gap-3">
                <p className="text-sm text-text-secondary">
                  {selectedTemplate ? <>Using template <span className="font-medium text-text-primary">{selectedTemplate.templateName}</span></> : 'Using a new mapping — reviewed above.'}
                </p>
                <div>
                  <label htmlFor="flex-portfolio-name" className="mb-1 block text-sm font-medium text-text-primary">Portfolio name</label>
                  <input
                    id="flex-portfolio-name"
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    data-testid="flex-portfolio-name-input"
                    className="rounded-btn border border-border bg-bg-primary px-2 py-1.5 text-sm text-text-primary"
                  />
                </div>

                {selectedTemplate && (
                  <div>
                    <label htmlFor="flex-existing-file" className="mb-1 block text-sm font-medium text-text-primary">File to import</label>
                    <input
                      id="flex-existing-file"
                      ref={existingFileInputRef}
                      type="file"
                      accept=".csv,.txt,.xls,.xlsx,.xlsm"
                      onChange={handleExistingFileChange}
                      data-testid="flex-existing-template-file-input"
                      className="block text-sm text-text-secondary file:mr-3 file:rounded-btn file:border-0 file:bg-accent file:px-3 file:py-1.5 file:text-white file:hover:bg-accent-hover"
                    />
                    {existingFileError && <p className="mt-1 text-sm text-danger">{existingFileError}</p>}
                  </div>
                )}

                <div>
                  {quotaStatus?.flexPortfolios && (
                    <QuotaIndicator label="Flex portfolios" metric={quotaStatus.flexPortfolios} testId="flex-quota-portfolios-form" />
                  )}
                  <button
                    type="submit"
                    disabled={createFlex.isPending || !name.trim() || (!!selectedTemplate && !existingFile) || atPortfolioLimit}
                    data-testid="flex-create-portfolio-submit"
                    className="mt-1 rounded-btn bg-accent px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-60"
                  >
                    {createFlex.isPending ? 'Creating…' : 'Create Portfolio'}
                  </button>
                  {createFlex.isError && (
                    <div
                      className={`mt-2 rounded-btn p-2 text-sm ${
                        createFlex.error instanceof ApiError && createFlex.error.status === 409
                          ? 'border border-warning/40 bg-warning/10 text-warning'
                          : 'text-danger'
                      }`}
                      data-testid="flex-create-portfolio-error"
                    >
                      {createFlex.error instanceof ApiError ? createFlex.error.message : 'Could not create the portfolio.'}
                    </div>
                  )}
                </div>
              </form>
            )}
          </div>
        )}

        {!selectedId && createStep === 'closed' && (
          <p className="text-sm text-text-secondary">Select a Flex portfolio, or create a new one to get started.</p>
        )}

        {selectedId && isLoading && <p className="text-sm text-text-secondary">Loading portfolio…</p>}

        {selectedId && portfolio && (
          <>
            {portfolio.flexTemplateStatus === 'Flex-Err' && (
              <FlexResolutionBanner
                portfolioId={selectedId}
                portfolioName={portfolio.name}
                sessionMapping={sessionMappingByPortfolio[selectedId] ?? null}
                onSaved={() => setSessionMappingByPortfolio((prev) => { const next = { ...prev }; delete next[selectedId]; return next; })}
                onDeleted={() => { setSelectedId(null); setSessionMappingByPortfolio((prev) => { const next = { ...prev }; delete next[selectedId]; return next; }); }}
              />
            )}

            {changingTemplate && (
              <div className="rounded-card bg-bg-card p-4 shadow-card">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-text-primary">Change Template — new mapping</h2>
                  <button type="button" onClick={() => setChangingTemplate(false)} className="text-sm text-text-secondary hover:underline">
                    Cancel
                  </button>
                </div>
                <p className="mb-3 text-sm text-text-secondary">
                  Upload a file and map its columns — this replaces the mapping this portfolio uses, after Inspect Data confirms it parses correctly.
                </p>
                <ColumnMappingWizard onReady={handleChangeTemplateReady} onCancel={() => setChangingTemplate(false)} />
                {changeTemplate.isError && (
                  <p className="mt-2 text-sm text-danger">
                    {changeTemplate.error instanceof ApiError ? changeTemplate.error.message : 'Could not change the template.'}
                  </p>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Left column: the six Allocation pills in one line, above the Allocation card. */}
              <div className="flex min-w-0 flex-col gap-2">
                <KpiCards portfolio={portfolio} group="allocation" />
                <div className="rounded-card bg-bg-card p-4 shadow-card">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-text-primary">Allocation</h2>
                    <AllocationModeToggle mode={allocationMode} onChange={setAllocationMode} showNextSectors={hasNextSectors(portfolio.holdings)} />
                  </div>
                  {/* Fixed height - every Allocation mode fills it, so the card never jumps when switching. */}
                  <div className="h-96">
                    <AllocationChart holdings={portfolio.holdings} mode={allocationMode} minStockValue={portfolio.chartMinStockValue} />
                  </div>
                </div>
              </div>
              {/* Right column: the six Performance pills above the Performance card. The card fills the column
                  height, which the grid row sets to match the Allocation column. */}
              <div className="flex min-w-0 flex-col gap-2">
                <KpiCards portfolio={portfolio} group="performance" />
                <div className="flex flex-1 flex-col rounded-card bg-bg-card p-4 shadow-card">
                  <div className="min-h-0 flex-1">
                    <PerformanceChart holdings={portfolio.holdings} refreshResult={refreshResult} cachedHistory={portfolio.performanceHistory} minStockValue={portfolio.chartMinStockValue} />
                  </div>
                </div>
              </div>
            </div>

            <div>
              <h2 className="mb-3 text-sm font-semibold text-text-primary">Holdings</h2>
              <HoldingsTable holdings={portfolio.holdings} portfolioId={selectedId} onSymbolClick={setPreviewSymbol} />
            </div>
          </>
        )}
      </main>

      {previewSymbol && <StockPreviewChart symbol={previewSymbol} onClose={() => setPreviewSymbol(null)} />}
    </>
  );
}
