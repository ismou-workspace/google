import { GOOGLE_API_PATHS, type GoogleConnection } from '@ismou-workspace/google-contracts';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionPage } from '../../src/pages/connection.page';
import { json, renderWithQueries, stubApi } from '../support';

const LINKED: GoogleConnection = {
  configured: true,
  googleEmail: 'ada@gmail.com',
  connectedAt: '2026-12-01T10:00:00.000Z',
  missingServices: [],
  services: { contacts: true, calendar: true, drive: false },
};

const CONNECTION = `GET ${GOOGLE_API_PATHS.connection}`;
const driveSetting = `PUT ${GOOGLE_API_PATHS.connectionService.replace(':service', 'drive')}`;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the connection page', () => {
  it('tells an administrator is needed when the bridge has no Google client', async () => {
    stubApi({ [CONNECTION]: json({ ...LINKED, configured: false, googleEmail: null }) });

    renderWithQueries(<ConnectionPage />);

    expect(await screen.findByText('Not set up yet')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('offers to link, through the bridge’s own address', async () => {
    stubApi({
      [CONNECTION]: json({ ...LINKED, googleEmail: null, connectedAt: null }),
    });

    renderWithQueries(<ConnectionPage />);

    const link = await screen.findByRole('link');
    expect(link.getAttribute('href')).toContain(GOOGLE_API_PATHS.connect);
  });

  it('shows the linked account, the services it misses, and each service’s switch', async () => {
    stubApi({ [CONNECTION]: json({ ...LINKED, missingServices: ['drive'] }) });

    renderWithQueries(<ConnectionPage />);

    expect(await screen.findByText(/ada@gmail\.com, since/)).toBeTruthy();
    expect(screen.getByText(/Drive won’t show what you have at Google/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Link again' })).toBeTruthy();
    const switches = screen.getAllByRole('switch');
    expect(switches.map((item) => item.getAttribute('aria-checked'))).toEqual([
      'true',
      'true',
      'false',
    ]);
  });

  it('moves a switch at once, and puts it back, telling why, when the bridge refuses', async () => {
    const calls = stubApi({
      [CONNECTION]: json(LINKED),
      [driveSetting]: json({ error: { message: 'Link your Google account first.' } }, 409),
    });

    renderWithQueries(<ConnectionPage />);
    const drive = (await screen.findAllByRole('switch'))[2] as HTMLElement;
    fireEvent.click(drive);

    await waitFor(() =>
      expect(calls.some(({ method, path }) => `${method} ${path}` === driveSetting)).toBe(true),
    );
    expect(calls.find(({ method }) => method === 'PUT')?.body).toEqual({ enabled: true });
    await waitFor(() =>
      expect((screen.getAllByRole('switch')[2] as HTMLElement).getAttribute('aria-checked')).toBe(
        'false',
      ),
    );
  });

  it('unlinks, then reads the link again', async () => {
    let linked = true;
    const calls = stubApi({
      [CONNECTION]: () =>
        json(linked ? LINKED : { ...LINKED, googleEmail: null, connectedAt: null })(),
      [`DELETE ${GOOGLE_API_PATHS.connection}`]: () => {
        linked = false;
        return new Response(null, { status: 204 });
      },
    });

    renderWithQueries(<ConnectionPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink' }));

    expect(await screen.findByText('No Google account linked')).toBeTruthy();
    expect(calls.filter(({ method }) => method === 'GET')).toHaveLength(2);
  });
});
