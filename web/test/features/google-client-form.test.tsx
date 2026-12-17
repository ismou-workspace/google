import { GOOGLE_API_PATHS, type GoogleClientSettings } from '@ismou-workspace/google-contracts';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GoogleClientForm } from '../../src/features/settings/google-client-form';
import { json, renderWithQueries, stubApi } from '../support';

const FIRST: GoogleClientSettings = {
  configured: false,
  clientId: null,
  clientSecretHint: null,
  redirectUri: 'http://localhost:5177/api/google/callback',
  updatedAt: null,
};

const SAVED: GoogleClientSettings = {
  ...FIRST,
  configured: true,
  clientId: 'id-1',
  clientSecretHint: 'cret',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const save = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;

describe('the client form', () => {
  it('needs an ID and a secret at first', () => {
    renderWithQueries(<GoogleClientForm settings={FIRST} />);
    expect(save().disabled).toBe(true);

    type('Client ID', 'id-1');
    expect(save().disabled).toBe(true);

    type('Client secret', 'secret');
    expect(save().disabled).toBe(false);
  });

  it('keeps the saved secret: nothing to save until something changes, then the ID alone', async () => {
    const calls = stubApi({
      [`PUT ${GOOGLE_API_PATHS.client}`]: json({ ...SAVED, clientId: 'id-2' }),
      [`GET ${GOOGLE_API_PATHS.client}`]: json({ ...SAVED, clientId: 'id-2' }),
      [`GET ${GOOGLE_API_PATHS.connection}`]: json({}),
    });
    renderWithQueries(<GoogleClientForm settings={SAVED} />);
    expect(save().disabled).toBe(true);
    expect(field('Client secret').placeholder).toBe('••••••••cret');

    type('Client ID', ' id-2 ');
    expect(save().disabled).toBe(false);
    fireEvent.click(save());

    await waitFor(() => expect(calls.some(({ method }) => method === 'PUT')).toBe(true));
    expect(calls.find(({ method }) => method === 'PUT')?.body).toEqual({ clientId: 'id-2' });
  });
});
