import { GOOGLE_TOPICS } from '@ismou-workspace/google-contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchClientSettings, removeClient, saveClient } from '../../api/client.api';
import { CONNECTION_QUERY_KEY } from '../use-connection';

/** What sets the links up, under their topic. */
const CLIENT_QUERY_KEY = [GOOGLE_TOPICS.connection, 'client'] as const;

/** The bridge's client at Google, as administrators see it (the secret's end only). */
export function useGoogleClient() {
  return useQuery({
    queryKey: CLIENT_QUERY_KEY,
    queryFn: ({ signal }) => fetchClientSettings(signal),
  });
}

/** The client changed: what it shows, and whether accounts can link Google, follow. */
function useRefresh() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: CLIENT_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: CONNECTION_QUERY_KEY }),
    ]);
}

export function useSaveGoogleClient() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: saveClient, onSuccess: refresh });
}

export function useRemoveGoogleClient() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: removeClient, onSuccess: refresh });
}
