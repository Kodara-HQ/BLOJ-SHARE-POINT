import { useQuery } from '@tanstack/react-query';
import { apiGet } from './client';

export interface Readiness {
  status: 'ok' | 'degraded';
  checks: Record<string, 'ok' | 'fail'>;
}

export interface Liveness {
  status: 'ok';
  version: string;
  uptimeSeconds: number;
}

export const healthKeys = {
  readiness: ['health', 'ready'] as const,
  liveness: ['health', 'live'] as const,
};

export function useReadiness() {
  return useQuery({
    queryKey: healthKeys.readiness,
    queryFn: ({ signal }) => apiGet<Readiness>('/health/ready', { signal, allowStatuses: [503] }),
    refetchInterval: 30_000,
  });
}

export function useLiveness() {
  return useQuery({
    queryKey: healthKeys.liveness,
    queryFn: ({ signal }) => apiGet<Liveness>('/health', { signal }),
  });
}
