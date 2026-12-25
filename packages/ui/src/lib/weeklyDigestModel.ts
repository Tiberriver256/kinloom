export type WeeklyDigestDeliveryProvider = 'resend' | 'cloudflare_email';
export type WeeklyDigestCronStatus = 'active' | 'awaiting_first_tick';
export type WeeklyDigestRunTriggerKind = 'scheduled' | 'manual' | 'manual_force';
export type WeeklyDigestRunStatus =
  'running' | 'sent' | 'partial' | 'partial_complete' | 'skipped_empty' | 'failed';
export type WeeklyDigestSuppressionReason = 'hard_bounce' | 'complaint' | 'provider_suppressed';

export interface WeeklyDigestPreviewData {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly html_bytes: number;
  readonly trimmed_count: number;
  readonly excluded_privacy_count?: number;
  readonly held_unreviewed_count?: number;
  readonly duplicate_warning_count?: number;
}

export interface WeeklyDigestDiagnosticsData {
  readonly enabled: boolean;
  readonly delivery_provider: WeeklyDigestDeliveryProvider;
  readonly subscriber_count: number;
  readonly cron_status: WeeklyDigestCronStatus;
  readonly warnings: readonly string[];
}

export interface WeeklyDigestRunSummary {
  readonly run_id: string;
  readonly week_key: string;
  readonly trigger_kind: WeeklyDigestRunTriggerKind;
  readonly triggered_by: string | null;
  readonly window_start: string;
  readonly window_end: string;
  readonly status: WeeklyDigestRunStatus;
  readonly batch_count: number;
  readonly recipient_count: number;
  readonly sent_count: number;
  readonly failed_count: number;
  readonly subject: string;
  readonly error_summary: string | null;
  readonly started_at: string;
  readonly completed_at: string | null;
}

export interface WeeklyDigestSubscriptionState {
  readonly enabled: boolean;
  readonly email: string;
  readonly subscribed: boolean;
  readonly suppressed: boolean;
  readonly suppression_reason: WeeklyDigestSuppressionReason | null;
}

export interface WeeklyDigestSendTestResult {
  readonly ok: boolean;
  readonly to: string;
  readonly messageId?: string | null | undefined;
  readonly outcome?: string | null | undefined;
}

export interface WeeklyDigestSendNowInput {
  readonly force?: boolean | undefined;
  readonly confirmForce?: boolean | undefined;
}

export interface WeeklyDigestSendNowResult {
  readonly run_id?: string | undefined;
  readonly status: string;
  readonly sent_count?: number | undefined;
  readonly failed_count?: number | undefined;
  readonly recipient_count: number;
}
