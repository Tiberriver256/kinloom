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
  readonly discussionReplyEmailOptOut: boolean | null;
  readonly researchRequestAlertOptOut: boolean | null;
  readonly preferencesLoading: boolean;
  readonly refreshResearchPreferences: () => Promise<void>;
  readonly updateResearchEmailOptOut: (optOut: boolean) => Promise<void>;
  readonly updateDiscussionReplyEmailOptOut: (optOut: boolean) => Promise<void>;
  readonly updateResearchRequestAlertOptOut: (optOut: boolean) => Promise<void>;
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
  discussionReplyEmailOptOut: null,
  researchRequestAlertOptOut: null,
  preferencesLoading: false,
  refreshResearchPreferences: async () => {},
  updateResearchEmailOptOut: async () => {},
  updateDiscussionReplyEmailOptOut: async () => {},
  updateResearchRequestAlertOptOut: async () => {},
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
  const [discussionReplyEmailOptOut, setDiscussionReplyEmailOptOut] = useState<boolean | null>(null);
  const [researchRequestAlertOptOut, setResearchRequestAlertOptOut] = useState<boolean | null>(null);
  const [preferencesLoading, setPreferencesLoading] = useState(false);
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
      setDiscussionReplyEmailOptOut(null);
      setResearchRequestAlertOptOut(null);
      return;
    }
    const reqId = ++prefsReqRef.current;
    setPreferencesLoading(true);
    try {
      const prefs = await client.getPreferences();
      if (reqId === prefsReqRef.current) {
        setResearchEmailOptOut(prefs ? prefs.research_email_opt_out : null);
        setDiscussionReplyEmailOptOut(prefs ? prefs.discussion_reply_email_opt_out : null);
        setResearchRequestAlertOptOut(prefs ? prefs.research_request_alert_opt_out : null);
      }
    } catch {
      if (reqId === prefsReqRef.current) {
        setResearchEmailOptOut(null);
        setDiscussionReplyEmailOptOut(null);
        setResearchRequestAlertOptOut(null);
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
      try {
        const updated = await client.setPreferences({ research_email_opt_out: optOut });
        setResearchEmailOptOut(updated.research_email_opt_out);
        setDiscussionReplyEmailOptOut(updated.discussion_reply_email_opt_out);
        setResearchRequestAlertOptOut(updated.research_request_alert_opt_out);
      } finally {
        setPreferencesLoading(false);
      }
    },
    [canManagePreferences, client]
  );

  const updateDiscussionReplyEmailOptOut = useCallback(
    async (optOut: boolean): Promise<void> => {
      if (!canManagePreferences) {
        return;
      }
      setPreferencesLoading(true);
      try {
        const updated = await client.setPreferences({ discussion_reply_email_opt_out: optOut });
        setResearchEmailOptOut(updated.research_email_opt_out);
        setDiscussionReplyEmailOptOut(updated.discussion_reply_email_opt_out);
        setResearchRequestAlertOptOut(updated.research_request_alert_opt_out);
      } finally {
        setPreferencesLoading(false);
      }
    },
    [canManagePreferences, client]
  );

  const updateResearchRequestAlertOptOut = useCallback(
    async (optOut: boolean): Promise<void> => {
      if (!canManagePreferences) {
        return;
      }
      setPreferencesLoading(true);
      try {
        const updated = await client.setPreferences({ research_request_alert_opt_out: optOut });
        setResearchEmailOptOut(updated.research_email_opt_out);
        setDiscussionReplyEmailOptOut(updated.discussion_reply_email_opt_out);
        setResearchRequestAlertOptOut(updated.research_request_alert_opt_out);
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
      discussionReplyEmailOptOut: canManagePreferences ? discussionReplyEmailOptOut : null,
      researchRequestAlertOptOut: canManagePreferences ? researchRequestAlertOptOut : null,
      preferencesLoading,
      refreshResearchPreferences,
      updateResearchEmailOptOut,
      updateDiscussionReplyEmailOptOut,
      updateResearchRequestAlertOptOut,
    }),
    [
      client,
      canManageResearch,
      openResearchCount,
      refreshOpenResearchCount,
      canManagePreferences,
      researchEmailOptOut,
      discussionReplyEmailOptOut,
      researchRequestAlertOptOut,
      preferencesLoading,
      refreshResearchPreferences,
      updateResearchEmailOptOut,
      updateDiscussionReplyEmailOptOut,
      updateResearchRequestAlertOptOut,
    ]
  );

  return <DiscussionsClientContext.Provider value={value}>{children}</DiscussionsClientContext.Provider>;
};

export function useDiscussionsClient(): DiscussionsClientContextValue {
  return useContext(DiscussionsClientContext);
}
