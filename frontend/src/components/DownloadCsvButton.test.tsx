import { describe, expect, test, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as client from '../api/client';
import DownloadCsvButton from './DownloadCsvButton';

let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;
let clickSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  createObjectURL = vi.fn(() => 'blob:fake');
  revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
  clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('DownloadCsvButton', () => {
  test('fetches the CSV from the given path and saves it under a dated, header-safe filename', async () => {
    const spy = vi.spyOn(client, 'apiDownload').mockResolvedValue(new Blob(['a,b\r\n'], { type: 'text/csv' }));
    let savedName = '';
    clickSpy.mockImplementation(function (this: HTMLAnchorElement) { savedName = this.download; });

    render(<DownloadCsvButton path="/portfolios/12/export.csv" fileLabel="Roth / IRA" />);
    await userEvent.click(screen.getByTestId('download-csv'));

    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    expect(spy).toHaveBeenCalledWith('/portfolios/12/export.csv');
    expect(savedName).toMatch(/^Roth_IRA_\d{4}-\d{2}-\d{2}\.csv$/);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake');
    expect(screen.queryByTestId('download-csv-error')).not.toBeInTheDocument();
  });

  test('shows the backend message when the download is refused, and saves nothing', async () => {
    vi.spyOn(client, 'apiDownload').mockRejectedValue(new client.ApiError(404, 'Portfolio not found.', null));

    render(<DownloadCsvButton path="/portfolios/999/export.csv" fileLabel="Gone" />);
    await userEvent.click(screen.getByTestId('download-csv'));

    expect(await screen.findByTestId('download-csv-error')).toHaveTextContent('Portfolio not found.');
    expect(clickSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('download-csv')).not.toBeDisabled();
  });

  test('is disabled while the file is being prepared', async () => {
    let release: (b: Blob) => void = () => {};
    vi.spyOn(client, 'apiDownload').mockReturnValue(new Promise<Blob>((r) => { release = r; }));

    render(<DownloadCsvButton path="/portfolios/1/export.csv" fileLabel="P" />);
    await userEvent.click(screen.getByTestId('download-csv'));

    expect(screen.getByTestId('download-csv')).toBeDisabled();
    expect(screen.getByTestId('download-csv')).toHaveTextContent('Preparing…');
    release(new Blob(['x']));
    await waitFor(() => expect(screen.getByTestId('download-csv')).not.toBeDisabled());
  });
});
