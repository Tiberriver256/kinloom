import type { ArchiveDataSource } from '@kinloom/core';
import type React from 'react';
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import type { DiscussionsClient } from '../lib/discussionModel.js';
import { useArchiveData } from './ArchiveDataContext.js';

export interface DiscussionsClientContextValue {
  readonly client: DiscussionsClient;
  readonly isAvailable: boolean;
  readonly openResearchCount: number | null;
  readonly refreshOpenResearchCount: () => Promise<void>;
  readonly setOpenResearchCount: (count: number | null) => void;
  readonly researchEmailOptOut: boolean | null;
  readonly preferencesLoading: boolean;
  readonly preferencesError: string | null;
  readonly refreshResearchPreferences: () => Promise<void>;
  readonly updateResearchEmailOptOut: (optOut: boolean) => Promise<void>;
}

function rejectUnavailable(): Promise<never> {
  return Promise.reject(new Error('Discussions require a live Kinloom archive server.'));
}

const DEFAULT_UNAVAILABLE_CLIENT: DiscussionsClient = {
  isAvailable: false,
  listDiscussions: async () => null,
  createThread: rejectUnavailable,
  addReply: rejectUnavailable,
  deleteComment: rejectUnavailable,
  getRevisionSnapshot: rejectUnavailable,
  getResearchRequestCounts: async () => null,
  listResearchRequests: async () => null,
  claimResearchRequest: rejectUnavailable,
  completeResearchRequest: rejectUnavailable,
  getPreferences: async () => null,
  setPreferences: rejectUnavailable,
};

const DiscussionsClientContext = createContext<DiscussionsClientContextValue>({
  client: DEFAULT_UNAVAILABLE_CLIENT,
  isAvailable: false,
  openResearchCount: null,
  refreshOpenResearchCount: async () => {},
  setOpenResearchCount: () => {},
  researchEmailOptOut: null,
  preferencesLoading: false,
  preferencesError: null,
  refreshResearchPreferences: async () => {},
  updateResearchEmailOptOut: async () => {},
});

function isDiscussionsClientCandidate(value: unknown): value is DiscussionsClient {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['isAvailable'] === 'boolean' &&
    typeof candidate['listDiscussions'] === 'function' &&
    typeof candidate['createThread'] === 'function'
  );
}

function extractDataSourceDiscussionsClient(dataSource: ArchiveDataSource): DiscussionsClient | null {
  const carrier = dataSource as ArchiveDataSource & { readonly discussions?: unknown };
  return isDiscussionsClientCandidate(carrier.discussions) ? carrier.discussions : null;
}

export interface DiscussionsClientProviderProps {
  readonly discussionsClient?: DiscussionsClient | undefined;
  readonly children: React.ReactNode;
}

export const DiscussionsClientProvider: React.FC<DiscussionsClientProviderProps> = ({
  discussionsClient: explicitClient,
  children,
}) => {
  const { dataSource, session } = useArchiveData();

  const client = useMemo<DiscussionsClient>(() => {
    if (explicitClient) {
      return explicitClient;
    }
    return extractDataSourceDiscussionsClient(dataSource) ?? DEFAULT_UNAVAILABLE_CLIENT;
  }, [explicitClient, dataSource]);

  const [openResearchCount, setOpenResearchCount] = useState<number | null>(null);
  const [researchEmailOptOut, setResearchEmailOptOut] = useState<boolean | null>(null);
  const [preferencesLoading, setPreferencesLoading] = useState(false);
  const [preferencesError, setPreferencesError] = useState<string | null>(null);
  const openCountReqRef = useRef(0);
  const prefsReqRef = useRef(0);

  const canManageResearch = Boolean(
    client.isAvailable &&
      session?.authenticated &&
      session.principal_kind === 'user' &&
      (session.role === 'editor' || session.role === 'admin')
  );
  const canManagePreferences = Boolean(
    client.isAvailable && session?.authenticated && session.principal_kind === 'user'
  );

  const refreshOpenResearchCount = useCallback(async (): Promise<void> => {
    if (!canManageResearch) {
      setOpenResearchCount(null);
      return;
    }
    const reqId = ++openCountReqRef.current;
    try {
      const result = await client.getResearchRequestCounts();
      if (reqId !== openCountReqRef.current) {
        return;
      }
      setOpenResearchCount(result ? result.counts.open : null);
    } catch {
      if (reqId === openCountReqRef.current) {
        setOpenResearchCount(null);
      }
    }
  }, [canManageResearch, client]);

  const refreshResearchPreferences = useCallback(async (): Promise<void> => {
    if (!canManagePreferences) {
      setResearchEmailOptOut(null);
      setPreferencesError(null);
      return;
    }
    const reqId = ++prefsReqRef.current;
    setPreferencesLoading(true);
    setPreferencesError(null);
    try {
      const prefs = await client.getPreferences();
      if (reqId === prefsReqRef.current) {
        setResearchEmailOptOut(prefs ? prefs.research_email_opt_out : null);
      }
    } catch {
      if (reqId === prefsReqRef.current) {
        setResearchEmailOptOut(null);
      }
    } finally {
      if (reqId === prefsReqRef.current) {
        setPreferencesLoading(false);
      }
    }
  }, [canManagePreferences, client]);

  const updateResearchEmailOptOut = useCallback(
    async (optOut: boolean): Promise<void> => {
      if (!canManagePreferences) {
        return;
      }
      setPreferencesLoading(true);
      setPreferencesError(null);
      try {
        const updated = await client.setPreferences({ research_email_opt_out: optOut });
        setResearchEmailOptOut(updated.research_email_opt_out);
      } catch (err) {
        setPreferencesError(
          err instanceof Error ? err.message : 'Could not update research email preference.'
        );
      } finally {
        setPreferencesLoading(false);
      }
    },
    [canManagePreferences, client]
  );

  const value = useMemo<DiscussionsClientContextValue>(
    () => ({
      client,
      isAvailable: client.isAvailable,
      openResearchCount: canManageResearch ? openResearchCount : null,
      refreshOpenResearchCount,
      setOpenResearchCount,
      researchEmailOptOut: canManagePreferences ? researchEmailOptOut : null,
      preferencesLoading,
      preferencesError: canManagePreferences ? preferencesError : null,
      refreshResearchPreferences,
      updateResearchEmailOptOut,
    }),
    [
      client,
      canManageResearch,
      openResearchCount,
      refreshOpenResearchCount,
      canManagePreferences,
      researchEmailOptOut,
      preferencesLoading,
      preferencesError,
      refreshResearchPreferences,
      updateResearchEmailOptOut,
    ]
  );

  return <DiscussionsClientContext.Provider value={value}>{children}</DiscussionsClientContext.Provider>;
};

export function useDiscussionsClient(): DiscussionsClientContextValue {
  return useContext(DiscussionsClientContext);
}
