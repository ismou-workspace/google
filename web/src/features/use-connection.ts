import { GOOGLE_TOPICS, type GoogleConnection } from '@ismou-workspace/google-contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { disconnect, fetchConnection, setServiceEnabled } from '../api/connection.api';

/** The account's link, under its topic: the bridge reports it when it changes. */
export const CONNECTION_QUERY_KEY = [GOOGLE_TOPICS.connection, 'link'] as const;

/** The signed-in account's link to Google. */
export function useConnection() {
  return useQuery({
    queryKey: CONNECTION_QUERY_KEY,
    queryFn: ({ signal }) => fetchConnection(signal),
  });
}

export function useDisconnect() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: disconnect,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CONNECTION_QUERY_KEY }),
  });
}

/**
 * Turns a service of the link on or off: the switch moves at once, and back when the bridge
 * refuses (`onError` tells why).
 */
export function useSetServiceEnabled({ onError }: { onError: (error: Error) => void }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: setServiceEnabled,
    onMutate: async ({ service, enabled }) => {
      await queryClient.cancelQueries({ queryKey: CONNECTION_QUERY_KEY });
      const previous = queryClient.getQueryData<GoogleConnection>(CONNECTION_QUERY_KEY);
      if (previous) {
        queryClient.setQueryData<GoogleConnection>(CONNECTION_QUERY_KEY, {
          ...previous,
          services: { ...previous.services, [service]: enabled },
        });
      }
      return { previous };
    },
    onError: (error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(CONNECTION_QUERY_KEY, context.previous);
      onError(error);
    },
    onSuccess: (connection) => queryClient.setQueryData(CONNECTION_QUERY_KEY, connection),
  });
}
