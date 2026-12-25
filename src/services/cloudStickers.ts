import type {User} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {db, handleFirestoreError, OperationType} from '../firebase';
import type {SendMode, StickerResult} from '../types/sticker';

export const ADMIN_EMAIL = 'aaaassss2017z@gmail.com';

export function isAdminUser(user: User | null | undefined): boolean {
  return Boolean(
    user &&
      user.emailVerified &&
      typeof user.email === 'string' &&
      user.email.trim().toLowerCase() === ADMIN_EMAIL,
  );
}

export interface SiteVisitorRecord {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  visitCount: number;
  stickerCount: number;
  deviceInfo: string;
  firstVisitAt: number;
  lastVisitAt: number;
}

export interface RegisteredUserRecord {
  uid: string;
  displayName: string;
  email: string;
  defaultPhone: string;
  photoURL: string;
  stickerCount: number;
  createdAt: number;
  updatedAt: number;
}

function detectDeviceSummary(): string {
  if (typeof navigator === 'undefined') return 'متصفح ويب';
  const ua = navigator.userAgent || '';
  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua)
    ? 'iOS'
    : /Windows/i.test(ua)
    ? 'Windows'
    : /Mac OS X|Macintosh/i.test(ua)
    ? 'Mac'
    : /Linux/i.test(ua)
    ? 'Linux'
    : 'Web';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/i.test(ua)
    ? 'Opera'
    : /Chrome\//i.test(ua) && !/Edg\//i.test(ua)
    ? 'Chrome'
    : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
    ? 'Safari'
    : /Firefox\//i.test(ua)
    ? 'Firefox'
    : 'Browser';
  return `${os} · ${browser}`.slice(0, 120);
}

const VALID_SEND_MODES: ReadonlySet<SendMode> = new Set([
  'native_sound_sticker',
  'sticker_and_audio',
  'video_with_audio',
  'sticker_only',
]);

export interface CloudUserSettings {
  defaultPhone: string;
  defaultSendMode: SendMode;
}

export async function ensureUserDocuments(user: User): Promise<void> {
  const uid = user.uid;
  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  const displayName = (user.displayName || user.email?.split('@')[0] || 'مستخدم').slice(0, 120);
  const photoURL = (user.photoURL || '').slice(0, 500);

  // Step 1: Ensure parent /users/{uid} exists first (required by parentUserExists rule)
  try {
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      await setDoc(userRef, {
        uid,
        displayName,
        photoURL,
        stickerCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(userRef, {
        displayName,
        photoURL,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }

  // Step 2: Ensure isolated /users/{uid}/private/settings exists sequentially (and repair missing email)
  const settingsPath = `users/${uid}/private/settings`;
  const settingsRef = doc(db, 'users', uid, 'private', 'settings');
  const safeEmail = (user.email || '').slice(0, 200);
  try {
    const settingsSnap = await getDoc(settingsRef);
    if (!settingsSnap.exists()) {
      await setDoc(settingsRef, {
        uid,
        email: safeEmail,
        defaultPhone: '',
        defaultSendMode: 'native_sound_sticker',
        updatedAt: serverTimestamp(),
      });
    } else if (safeEmail && settingsSnap.data()?.email !== safeEmail) {
      await updateDoc(settingsRef, {
        email: safeEmail,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, settingsPath);
  }
}

const recentVisitorSyncMap = new Map<string, number>();

export async function recordSiteVisitorEntry(user: User, isHeartbeat = false): Promise<void> {
  if (!user.emailVerified) return;
  const uid = user.uid;
  const now = Date.now();
  const lastSync = recentVisitorSyncMap.get(uid) || 0;
  if (now - lastSync < (isHeartbeat ? 90_000 : 25_000)) {
    return;
  }
  recentVisitorSyncMap.set(uid, now);

  const visitorPath = `siteVisitors/${uid}`;
  const visitorRef = doc(db, 'siteVisitors', uid);
  const displayName = (user.displayName || user.email?.split('@')[0] || 'زائر').slice(0, 120);
  const email = (user.email || '').slice(0, 200);
  const photoURL = (user.photoURL || '').slice(0, 500);
  const deviceInfo = detectDeviceSummary();

  let userStickerCount = 0;
  try {
    const userSnap = await getDoc(doc(db, 'users', uid));
    const countVal = userSnap.data()?.stickerCount;
    if (typeof countVal === 'number' && Number.isFinite(countVal) && countVal >= 0) {
      userStickerCount = Math.min(10000, Math.round(countVal));
    }
  } catch {
    // Ignore non-critical sticker count lookup
  }

  try {
    const snap = await getDoc(visitorRef);
    if (!snap.exists()) {
      await setDoc(visitorRef, {
        uid,
        displayName,
        email,
        photoURL,
        visitCount: 1,
        stickerCount: userStickerCount,
        deviceInfo,
        firstVisitAt: serverTimestamp(),
        lastVisitAt: serverTimestamp(),
      });
    } else {
      const existingData = snap.data();
      const prevVisits =
        typeof existingData.visitCount === 'number' && existingData.visitCount >= 1
          ? Math.min(99999, Math.round(existingData.visitCount))
          : 1;
      const prevStickers =
        typeof existingData.stickerCount === 'number' && existingData.stickerCount >= 0
          ? Math.min(10000, Math.round(existingData.stickerCount))
          : 0;
      const lastVisitMs =
        existingData.lastVisitAt instanceof Timestamp ? existingData.lastVisitAt.toMillis() : 0;
      const shouldIncrement = !isHeartbeat || now - lastVisitMs > 10 * 60 * 1000;
      await updateDoc(visitorRef, {
        displayName,
        email,
        photoURL,
        visitCount: Math.min(99999, prevVisits + (shouldIncrement ? 1 : 0)),
        stickerCount: Math.max(prevStickers, userStickerCount),
        deviceInfo,
        lastVisitAt: serverTimestamp(),
      });
    }
  } catch (error) {
    recentVisitorSyncMap.delete(uid);
    handleFirestoreError(error, OperationType.WRITE, visitorPath);
  }
}

export async function fetchRegisteredUsersForAdmin(): Promise<RegisteredUserRecord[]> {
  const usersPath = 'users';
  let usersSnap;
  try {
    usersSnap = await getDocs(query(collection(db, usersPath), limit(150)));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, usersPath);
  }

  const baseProfiles: RegisteredUserRecord[] = usersSnap.docs.map((docSnap) => {
    const d = docSnap.data();
    const createdAt = d.createdAt instanceof Timestamp ? d.createdAt.toMillis() : Date.now();
    const updatedAt = d.updatedAt instanceof Timestamp ? d.updatedAt.toMillis() : createdAt;
    return {
      uid: typeof d.uid === 'string' ? d.uid : docSnap.id,
      displayName: typeof d.displayName === 'string' ? d.displayName : 'مستخدم',
      email: '',
      defaultPhone: '',
      photoURL: typeof d.photoURL === 'string' ? d.photoURL : '',
      stickerCount: typeof d.stickerCount === 'number' ? d.stickerCount : 0,
      createdAt,
      updatedAt,
    };
  });

  // Load isolated private email & saved WhatsApp phone for each registered user in small batches
  const BATCH_SIZE = 15;
  for (let i = 0; i < baseProfiles.length; i += BATCH_SIZE) {
    const slice = baseProfiles.slice(i, i + BATCH_SIZE);
    await Promise.all(
      slice.map(async (profile) => {
        try {
          const settingsSnap = await getDoc(
            doc(db, 'users', profile.uid, 'private', 'settings'),
          );
          if (settingsSnap.exists()) {
            const sd = settingsSnap.data();
            if (typeof sd.email === 'string') {
              profile.email = sd.email;
            }
            if (typeof sd.defaultPhone === 'string') {
              profile.defaultPhone = sd.defaultPhone;
            }
          }
        } catch {
          // Ignore individual private settings read failures
        }
      }),
    );
  }

  baseProfiles.sort((a, b) => b.updatedAt - a.updatedAt);
  return baseProfiles;
}

export function subscribeSiteVisitors(
  onData: (visitors: SiteVisitorRecord[]) => void,
  onError: (err: Error) => void,
): () => void {
  // Single-collection bounded query with client-side sort avoids Enterprise missing-index errors
  const q = query(collection(db, 'siteVisitors'), limit(150));

  return onSnapshot(
    q,
    (snapshot) => {
      const rows: SiteVisitorRecord[] = snapshot.docs.map((docSnap) => {
        const d = docSnap.data();
        const firstTs =
          d.firstVisitAt instanceof Timestamp ? d.firstVisitAt.toMillis() : Date.now();
        const lastTs =
          d.lastVisitAt instanceof Timestamp ? d.lastVisitAt.toMillis() : firstTs;
        return {
          uid: typeof d.uid === 'string' ? d.uid : docSnap.id,
          displayName: typeof d.displayName === 'string' ? d.displayName : 'زائر',
          email: typeof d.email === 'string' ? d.email : '',
          photoURL: typeof d.photoURL === 'string' ? d.photoURL : '',
          visitCount: typeof d.visitCount === 'number' ? d.visitCount : 1,
          stickerCount: typeof d.stickerCount === 'number' ? d.stickerCount : 0,
          deviceInfo: typeof d.deviceInfo === 'string' ? d.deviceInfo : 'Web',
          firstVisitAt: firstTs,
          lastVisitAt: lastTs,
        };
      });
      rows.sort((a, b) => b.lastVisitAt - a.lastVisitAt);
      onData(rows);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'siteVisitors');
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export async function deleteSiteVisitor(visitorId: string): Promise<void> {
  const safeId = visitorId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return;
  const visitorPath = `siteVisitors/${safeId}`;
  try {
    await deleteDoc(doc(db, 'siteVisitors', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, visitorPath);
  }
}

export async function loadUserSettings(uid: string): Promise<CloudUserSettings | null> {
  const settingsPath = `users/${uid}/private/settings`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'private', 'settings'));
    if (!snap.exists()) return null;
    const data = snap.data();
    const defaultPhone = typeof data.defaultPhone === 'string' ? data.defaultPhone : '';
    const rawMode = data.defaultSendMode as SendMode;
    const defaultSendMode = VALID_SEND_MODES.has(rawMode) ? rawMode : 'native_sound_sticker';
    return {defaultPhone, defaultSendMode};
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, settingsPath);
  }
}

export async function saveUserSettings(
  uid: string,
  email: string,
  defaultPhone: string,
  defaultSendMode: SendMode,
): Promise<void> {
  const settingsPath = `users/${uid}/private/settings`;
  const safeMode = VALID_SEND_MODES.has(defaultSendMode)
    ? defaultSendMode
    : 'native_sound_sticker';
  try {
    await updateDoc(doc(db, 'users', uid, 'private', 'settings'), {
      email: email.slice(0, 200),
      defaultPhone: defaultPhone.slice(0, 32),
      defaultSendMode: safeMode,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, settingsPath);
  }
}

export interface CloudWhatsAppVault {
  encryptedVault: string;
  connectedPhone: string;
  connectedName: string;
  vaultHash: string;
}

export async function loadWhatsAppVault(uid: string): Promise<CloudWhatsAppVault | null> {
  const vaultPath = `users/${uid}/private/whatsappSession`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'private', 'whatsappSession'));
    if (!snap.exists()) return null;
    const d = snap.data();
    if (typeof d.encryptedVault !== 'string' || d.encryptedVault.length < 16) {
      return null;
    }
    return {
      encryptedVault: d.encryptedVault,
      connectedPhone: typeof d.connectedPhone === 'string' ? d.connectedPhone : '',
      connectedName: typeof d.connectedName === 'string' ? d.connectedName : '',
      vaultHash: typeof d.vaultHash === 'string' ? d.vaultHash : '',
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, vaultPath);
  }
}

export async function saveWhatsAppVault(uid: string, vault: CloudWhatsAppVault): Promise<void> {
  const vaultPath = `users/${uid}/private/whatsappSession`;
  if (!vault.encryptedVault || vault.encryptedVault.length > 700_000) return;

  try {
    const ref = doc(db, 'users', uid, 'private', 'whatsappSession');
    const existingSnap = await getDoc(ref);
    const payload = {
      uid,
      encryptedVault: vault.encryptedVault,
      connectedPhone: (vault.connectedPhone || '').slice(0, 32),
      connectedName: (vault.connectedName || '').slice(0, 120),
      vaultHash: (vault.vaultHash || 'v1').slice(0, 128),
      updatedAt: serverTimestamp(),
    };
    if (!existingSnap.exists()) {
      await setDoc(ref, payload);
    } else {
      await updateDoc(ref, {
        encryptedVault: payload.encryptedVault,
        connectedPhone: payload.connectedPhone,
        connectedName: payload.connectedName,
        vaultHash: payload.vaultHash,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, vaultPath);
  }
}

export async function deleteWhatsAppVault(uid: string): Promise<void> {
  const vaultPath = `users/${uid}/private/whatsappSession`;
  try {
    const ref = doc(db, 'users', uid, 'private', 'whatsappSession');
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      await deleteDoc(ref);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, vaultPath);
  }
}

export function subscribeSavedStickers(
  uid: string,
  onData: (stickers: StickerResult[]) => void,
  onError: (err: Error) => void,
): () => void {
  const collectionPath = `users/${uid}/stickers`;
  // Uses single-field index on ownerId + reverse-timestamp ID ordering (zero composite index needed)
  const q = query(
    collection(db, 'users', uid, 'stickers'),
    where('ownerId', '==', uid),
    limit(30),
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items: StickerResult[] = snapshot.docs.map((docSnap) => {
        const d = docSnap.data();
        const createdTs =
          d.createdAt instanceof Timestamp ? d.createdAt.toMillis() : Date.now();
        return {
          id: docSnap.id,
          stickerDataUrl: typeof d.stickerDataUrl === 'string' ? d.stickerDataUrl : '',
          audioDataUrl:
            typeof d.audioDataUrl === 'string' && d.audioDataUrl.length > 0
              ? d.audioDataUrl
              : null,
          videoDataUrl: null,
          sizeBytes: typeof d.sizeBytes === 'number' ? d.sizeBytes : 0,
          width: typeof d.width === 'number' ? d.width : 512,
          height: typeof d.height === 'number' ? d.height : 512,
          durationSec: typeof d.durationSec === 'number' ? d.durationSec : 3,
          fpsUsed: typeof d.fpsUsed === 'number' ? d.fpsUsed : 12,
          qualityUsed: typeof d.qualityUsed === 'number' ? d.qualityUsed : 70,
          hasAudio: Boolean(d.hasAudio),
          whatsappCompliant: Boolean(d.whatsappCompliant),
          caption: typeof d.caption === 'string' ? d.caption : '',
          createdAt: createdTs,
          cloudSaved: true,
        };
      });
      items.sort((a, b) => b.createdAt - a.createdAt);
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, collectionPath);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export async function saveStickerToCloud(
  uid: string,
  sticker: StickerResult,
): Promise<{savedId: string; saved: boolean}> {
  if (
    !sticker.stickerDataUrl.startsWith('data:image/webp;base64,') ||
    sticker.stickerDataUrl.length > 720_000 ||
    sticker.sizeBytes > 520_000
  ) {
    return {savedId: sticker.id, saved: false};
  }

  let safeAudio = '';
  if (
    typeof sticker.audioDataUrl === 'string' &&
    sticker.audioDataUrl.startsWith('data:audio/ogg;base64,') &&
    sticker.audioDataUrl.length <= 260_000
  ) {
    safeAudio = sticker.audioDataUrl;
  }

  // Inverted millisecond prefix ensures newest docs sort first under ownerId equality queries
  const revTs = String(Math.max(0, 9999999999999 - Date.now())).padStart(13, '0');
  const suffix = (sticker.id || 'stk').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'stk';
  const stickerId = `${revTs}_${suffix}`;
  const docPath = `users/${uid}/stickers/${stickerId}`;

  try {
    await setDoc(doc(db, 'users', uid, 'stickers', stickerId), {
      ownerId: uid,
      stickerDataUrl: sticker.stickerDataUrl,
      audioDataUrl: safeAudio,
      sizeBytes: Math.max(1, Math.min(520_000, Math.round(sticker.sizeBytes || 1))),
      width: 512,
      height: 512,
      durationSec: Math.max(0.1, Math.min(20, Number(sticker.durationSec || 3))),
      fpsUsed: Math.max(1, Math.min(60, Math.round(sticker.fpsUsed || 12))),
      qualityUsed: Math.max(1, Math.min(100, Math.round(sticker.qualityUsed || 70))),
      hasAudio: Boolean(sticker.hasAudio),
      whatsappCompliant: Boolean(sticker.whatsappCompliant),
      caption: (sticker.caption || '').slice(0, 100),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }

  try {
    await updateDoc(doc(db, 'users', uid), {
      stickerCount: increment(1),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Best-effort counter update; sticker document itself is already persisted
  }

  try {
    await updateDoc(doc(db, 'siteVisitors', uid), {
      stickerCount: increment(1),
      lastVisitAt: serverTimestamp(),
    });
  } catch {
    // Best-effort visitor stats sync
  }

  return {savedId: stickerId, saved: true};
}

export async function deleteStickerFromCloud(uid: string, stickerId: string): Promise<void> {
  const safeId = stickerId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return;
  const docPath = `users/${uid}/stickers/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'stickers', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }

  try {
    const userRef = doc(db, 'users', uid);
    const snap = await getDoc(userRef);
    const currentCount = typeof snap.data()?.stickerCount === 'number' ? snap.data()!.stickerCount : 0;
    if (currentCount > 0) {
      await updateDoc(userRef, {
        stickerCount: increment(-1),
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Ignore non-critical counter decrement errors
  }
}

export interface SupportMessageRecord {
  id: string;
  uid: string;
  senderName: string;
  senderEmail: string;
  senderPhotoURL: string;
  phone: string;
  message: string;
  status: 'unread' | 'read';
  readAt: number | null;
  adminReply: string;
  repliedAt: number | null;
  repliedBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface SupportQuotaStatus {
  used: number;
  limit: number;
  remaining: number;
  resetAt: number | null;
}

export const SUPPORT_DAILY_LIMIT = 2;
const SUPPORT_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;

function formatSupportQuotaWait(resetAt: number | null): string {
  if (!resetAt) return '24 ساعة';
  const diffMs = Math.max(60_000, resetAt - Date.now());
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours} ساعة و${minutes} دقيقة`;
  if (hours > 0) return `${hours} ساعة`;
  return `${minutes} دقيقة`;
}

function mapSupportDocToRecord(id: string, d: Record<string, unknown>): SupportMessageRecord {
  const createdAt = d.createdAt instanceof Timestamp ? d.createdAt.toMillis() : Date.now();
  const updatedAt = d.updatedAt instanceof Timestamp ? d.updatedAt.toMillis() : createdAt;
  const readAt = d.readAt instanceof Timestamp ? d.readAt.toMillis() : null;
  const repliedAt = d.repliedAt instanceof Timestamp ? d.repliedAt.toMillis() : null;
  return {
    id,
    uid: typeof d.uid === 'string' ? d.uid : '',
    senderName: typeof d.senderName === 'string' ? d.senderName : 'مستخدم',
    senderEmail: typeof d.senderEmail === 'string' ? d.senderEmail : '',
    senderPhotoURL: typeof d.senderPhotoURL === 'string' ? d.senderPhotoURL : '',
    phone: typeof d.phone === 'string' ? d.phone : '',
    message: typeof d.message === 'string' ? d.message : '',
    status: d.status === 'read' ? 'read' : 'unread',
    readAt,
    adminReply: typeof d.adminReply === 'string' ? d.adminReply : '',
    repliedAt,
    repliedBy: typeof d.repliedBy === 'string' ? d.repliedBy : '',
    createdAt,
    updatedAt,
  };
}

export function computeSupportQuotaStatus(
  quotaDoc: {windowStartMs: number; count: number} | null,
  recentMessageTimestamps: number[],
): SupportQuotaStatus {
  const now = Date.now();
  const cutoff = now - SUPPORT_QUOTA_WINDOW_MS;
  const activeMsgTs = recentMessageTimestamps.filter((ts) => ts > cutoff).sort((a, b) => a - b);

  let usedFromDoc = 0;
  let docResetAt: number | null = null;
  if (quotaDoc && quotaDoc.windowStartMs > cutoff) {
    usedFromDoc = Math.max(0, Math.min(SUPPORT_DAILY_LIMIT, quotaDoc.count));
    docResetAt = quotaDoc.windowStartMs + SUPPORT_QUOTA_WINDOW_MS;
  }

  const used = Math.min(SUPPORT_DAILY_LIMIT, Math.max(usedFromDoc, activeMsgTs.length));
  const remaining = Math.max(0, SUPPORT_DAILY_LIMIT - used);
  let resetAt: number | null = null;
  if (remaining === 0) {
    resetAt = docResetAt ?? (activeMsgTs.length > 0 ? activeMsgTs[0] + SUPPORT_QUOTA_WINDOW_MS : now + SUPPORT_QUOTA_WINDOW_MS);
  }
  return {
    used,
    limit: SUPPORT_DAILY_LIMIT,
    remaining,
    resetAt,
  };
}

export async function fetchUserSupportQuota(
  uid: string,
  knownMessages?: SupportMessageRecord[],
): Promise<SupportQuotaStatus> {
  let quotaDoc: {windowStartMs: number; count: number} | null = null;
  try {
    const userSnap = await getDoc(doc(db, 'users', uid)).catch(() => null);
    if (userSnap && userSnap.exists()) {
      const snap = await getDoc(doc(db, 'users', uid, 'private', 'supportQuota'));
      if (snap.exists()) {
        const d = snap.data();
        const windowStartMs = d.windowStartAt instanceof Timestamp ? d.windowStartAt.toMillis() : 0;
        const count = typeof d.count === 'number' ? d.count : 0;
        if (windowStartMs > 0) {
          quotaDoc = {windowStartMs, count};
        }
      }
    }
  } catch {
    // Fallback cleanly to message timestamps if quota doc does not exist yet
  }

  let msgTimestamps: number[] = [];
  if (knownMessages) {
    msgTimestamps = knownMessages.map((m) => m.createdAt);
  } else {
    try {
      const msgsSnap = await getDocs(
        query(collection(db, 'supportMessages'), where('uid', '==', uid), limit(20)),
      );
      msgTimestamps = msgsSnap.docs.map((ds) => {
        const ts = ds.data().createdAt;
        return ts instanceof Timestamp ? ts.toMillis() : Date.now();
      });
    } catch {
      msgTimestamps = [];
    }
  }

  return computeSupportQuotaStatus(quotaDoc, msgTimestamps);
}

export async function sendSupportMessage(
  user: User,
  input: {phone?: string; message: string},
): Promise<string> {
  const cleanMessage = input.message.trim().slice(0, 1000);
  if (!cleanMessage) {
    throw new Error('يرجى كتابة نص الرسالة أولاً.');
  }

  const uid = user.uid;
  const userDocRef = doc(db, 'users', uid);
  const userDocSnap = await getDoc(userDocRef).catch(() => null);
  if (!userDocSnap || !userDocSnap.exists()) {
    await ensureUserDocuments(user);
  }

  const quotaRef = doc(db, 'users', uid, 'private', 'supportQuota');
  let quotaExists = false;
  let windowStartMs = 0;
  let currentCount = 0;

  try {
    const quotaSnap = await getDoc(quotaRef);
    if (quotaSnap.exists()) {
      quotaExists = true;
      const qd = quotaSnap.data();
      windowStartMs = qd.windowStartAt instanceof Timestamp ? qd.windowStartAt.toMillis() : 0;
      currentCount = typeof qd.count === 'number' ? qd.count : 0;
    }
  } catch {
    quotaExists = false;
  }

  let recentIn24h = 0;
  let oldestRecentMs = 0;
  try {
    const msgsSnap = await getDocs(
      query(collection(db, 'supportMessages'), where('uid', '==', uid), limit(20)),
    );
    const cutoff = Date.now() - SUPPORT_QUOTA_WINDOW_MS;
    const recentTs = msgsSnap.docs
      .map((ds) => {
        const ts = ds.data().createdAt;
        return ts instanceof Timestamp ? ts.toMillis() : Date.now();
      })
      .filter((ms) => ms > cutoff)
      .sort((a, b) => a - b);
    recentIn24h = recentTs.length;
    oldestRecentMs = recentTs[0] || 0;
  } catch {
    recentIn24h = 0;
  }

  const now = Date.now();
  const windowActive = quotaExists && windowStartMs > now - SUPPORT_QUOTA_WINDOW_MS;

  if (windowActive && currentCount >= SUPPORT_DAILY_LIMIT) {
    throw new Error(
      `وصلت للحد الأقصى (رسالتان كل 24 ساعة). يمكنك إرسال رسالة جديدة بعد ${formatSupportQuotaWait(windowStartMs + SUPPORT_QUOTA_WINDOW_MS)}.`,
    );
  }
  if (!quotaExists && recentIn24h >= SUPPORT_DAILY_LIMIT) {
    throw new Error(
      `وصلت للحد الأقصى (رسالتان كل 24 ساعة). يمكنك إرسال رسالة جديدة بعد ${formatSupportQuotaWait(oldestRecentMs + SUPPORT_QUOTA_WINDOW_MS)}.`,
    );
  }

  const rawName = (user.displayName || user.email?.split('@')[0] || 'مستخدم').trim();
  const senderName = (rawName || 'مستخدم').slice(0, 120);
  const senderEmail = (user.email || '').trim().slice(0, 200);
  const rawPhoto = (user.photoURL || '').trim();
  const senderPhotoURL =
    rawPhoto.startsWith('https://') && rawPhoto.length >= 11 ? rawPhoto.slice(0, 500) : '';
  const phone = (input.phone || '').trim().slice(0, 32);

  const revTs = String(Math.max(0, 9999999999999 - Date.now())).padStart(13, '0');
  const randomSuffix = Math.random().toString(36).slice(2, 10).replace(/[^a-zA-Z0-9]/g, 'x');
  const messageId = `msg_${revTs}_${randomSuffix}`;
  const docPath = `supportMessages/${messageId}`;

  const batch = writeBatch(db);
  batch.set(doc(db, 'supportMessages', messageId), {
    uid,
    senderName,
    senderEmail,
    senderPhotoURL,
    phone,
    message: cleanMessage,
    status: 'unread',
    readAt: null,
    adminReply: '',
    repliedAt: null,
    repliedBy: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  if (!quotaExists) {
    const initialCount = recentIn24h === 1 ? 2 : 1;
    batch.set(quotaRef, {
      uid,
      windowStartAt: serverTimestamp(),
      count: initialCount,
      updatedAt: serverTimestamp(),
    });
  } else if (windowActive) {
    batch.update(quotaRef, {
      count: currentCount + 1,
      updatedAt: serverTimestamp(),
    });
  } else {
    batch.update(quotaRef, {
      windowStartAt: serverTimestamp(),
      count: 1,
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }

  return messageId;
}

export function subscribeUserSupportMessages(
  uid: string,
  onData: (messages: SupportMessageRecord[]) => void,
  onError: (err: Error) => void,
): () => void {
  const q = query(collection(db, 'supportMessages'), where('uid', '==', uid), limit(50));

  return onSnapshot(
    q,
    (snapshot) => {
      const list: SupportMessageRecord[] = snapshot.docs.map((docSnap) =>
        mapSupportDocToRecord(docSnap.id, docSnap.data()),
      );
      list.sort((a, b) => b.createdAt - a.createdAt);
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'supportMessages');
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export function subscribeSupportMessagesForAdmin(
  onData: (messages: SupportMessageRecord[]) => void,
  onError: (err: Error) => void,
): () => void {
  const q = query(collection(db, 'supportMessages'), limit(200));

  return onSnapshot(
    q,
    (snapshot) => {
      const list: SupportMessageRecord[] = snapshot.docs.map((docSnap) =>
        mapSupportDocToRecord(docSnap.id, docSnap.data()),
      );
      list.sort((a, b) => b.createdAt - a.createdAt);
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'supportMessages');
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export async function markSupportMessageStatus(
  messageId: string,
  status: 'read' | 'unread',
): Promise<void> {
  const safeId = messageId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return;
  const docPath = `supportMessages/${safeId}`;
  try {
    await updateDoc(doc(db, 'supportMessages', safeId), {
      status,
      readAt: status === 'read' ? serverTimestamp() : null,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function markSupportMessagesAsRead(messageIds: string[]): Promise<void> {
  const cleanIds = Array.from(
    new Set(messageIds.map((id) => id.replace(/[^a-zA-Z0-9_-]/g, '')).filter(Boolean)),
  ).slice(0, 40);
  if (cleanIds.length === 0) return;

  const batch = writeBatch(db);
  for (const safeId of cleanIds) {
    batch.update(doc(db, 'supportMessages', safeId), {
      status: 'read',
      readAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'supportMessages');
  }
}

export async function replyToSupportMessage(
  messageId: string,
  replyText: string,
  adminEmail: string,
  existingReadAtMs?: number | null,
): Promise<void> {
  const safeId = messageId.replace(/[^a-zA-Z0-9_-]/g, '');
  const cleanReply = replyText.trim().slice(0, 1000);
  if (!safeId || !cleanReply) {
    throw new Error('يرجى كتابة نص الرد أولاً.');
  }
  const safeAdmin = (adminEmail || ADMIN_EMAIL).trim().slice(0, 200);
  const docPath = `supportMessages/${safeId}`;
  try {
    await updateDoc(doc(db, 'supportMessages', safeId), {
      status: 'read',
      readAt: existingReadAtMs ? Timestamp.fromMillis(existingReadAtMs) : serverTimestamp(),
      adminReply: cleanReply,
      repliedAt: serverTimestamp(),
      repliedBy: safeAdmin,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function deleteSupportMessage(messageId: string): Promise<void> {
  const safeId = messageId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return;
  const docPath = `supportMessages/${safeId}`;
  try {
    await deleteDoc(doc(db, 'supportMessages', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

