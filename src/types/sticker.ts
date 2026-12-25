export type StickerShape = 'square' | 'rounded' | 'circle';
export type StickerFit = 'cover' | 'contain';
export type CaptionPosition = 'bottom' | 'top';
export type QualityMode = 'ultra' | 'fast';
export type VideoPlatform =
  | 'tiktok'
  | 'youtube'
  | 'facebook'
  | 'instagram'
  | 'twitter'
  | 'social';

export type SendMode =
  | 'native_sound_sticker'
  | 'sticker_and_audio'
  | 'video_with_audio'
  | 'sticker_only';

export interface StickerResult {
  id: string;
  stickerDataUrl: string;
  audioDataUrl?: string | null;
  videoDataUrl?: string | null;
  sizeBytes: number;
  width: number;
  height: number;
  durationSec: number;
  fpsUsed: number;
  qualityUsed: number;
  hasAudio: boolean;
  whatsappCompliant: boolean;
  caption: string;
  createdAt: number;
  cloudSaved?: boolean;
}

export type WhatsAppLinkStatus = 'disconnected' | 'connecting' | 'qr' | 'connected';

export interface PairingQuotaInfo {
  used: number;
  limit: number;
  remaining: number;
  resetAt: number | null;
  unlimited?: boolean;
}

export interface WhatsAppSessionSnapshot {
  status: WhatsAppLinkStatus;
  qrDataUrl: string | null;
  pairingCode: string | null;
  connectedPhone: string | null;
  connectedName: string | null;
  lastError: string | null;
  pairingQuota?: PairingQuotaInfo;
}

export interface SecurityStatusSummary {
  passcodeConfigured: boolean;
  envPasscodeEnforced: boolean;
  authenticated: boolean;
  activeSessionsCount: number;
  blockedAttemptsCount: number;
}
