import {createCipheriv, createHash, createHmac, timingSafeEqual} from 'node:crypto';
import {
  generateWAMessageFromContent,
  getMediaKeys,
  prepareWAMessageMedia,
  proto,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';

const FIELD_STICKER = 26; // Message.stickerMessage
const FIELD_STICKER_AUDIO = 26; // StickerMessage.<audioMessage>
const FIELD_SOUND_WRAPPER = 134; // Message.<FutureProofMessage for sound sticker>
const FIELD_FUTURE_PROOF_MESSAGE = 1;
const SIDECAR_CHUNK = 64 * 1024;

export const SOUND_STICKER_BYTES = Symbol.for('ts-malik-magal.sound-sticker-wrapper');

type MarkedMessage = proto.IMessage & {
  [SOUND_STICKER_BYTES]?: Uint8Array;
};

function varint(value: number): Buffer {
  const bytes: number[] = [];
  let v = value;
  do {
    let byte = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) {
      byte |= 0x80;
    }
    bytes.push(byte);
  } while (v > 0);
  return Buffer.from(bytes);
}

function lengthField(field: number, payload: Uint8Array): Buffer {
  return Buffer.concat([varint(field * 8 + 2), varint(payload.length), payload]);
}

export function buildSoundStickerWrapper(
  sticker: proto.Message.IStickerMessage,
  audio: proto.Message.IAudioMessage,
): Buffer {
  const stickerBytes = Buffer.concat([
    proto.Message.StickerMessage.encode(sticker).finish(),
    lengthField(FIELD_STICKER_AUDIO, proto.Message.AudioMessage.encode(audio).finish()),
  ]);
  const innerMessage = lengthField(FIELD_STICKER, stickerBytes);
  return lengthField(FIELD_FUTURE_PROOF_MESSAGE, innerMessage);
}

let encoderInstalled = false;

export function installSoundStickerEncoder(): void {
  if (encoderInstalled) return;
  const original = proto.Message.encode as (
    message: MarkedMessage,
    writer?: unknown,
    ...rest: unknown[]
  ) => ReturnType<typeof proto.Message.encode>;
  const patched = function encode(
    message: MarkedMessage,
    writer?: Parameters<typeof proto.Message.encode>[1],
    ...extraArgs: unknown[]
  ) {
    const wrapper = message?.[SOUND_STICKER_BYTES];
    if (!wrapper) {
      return original.call(proto.Message, message, writer, ...extraArgs);
    }
    // Keep stickerMessage on the original object so Baileys sets mediatype="sticker",
    // but omit field 26 during serialization and write field 134 instead.
    const {stickerMessage: _omitTopLevelSticker, ...rest} = message;
    const out = original.call(proto.Message, rest, writer, ...extraArgs);
    out.uint32(FIELD_SOUND_WRAPPER * 8 + 2).bytes(wrapper);
    return out;
  };
  proto.Message.encode = patched as typeof proto.Message.encode;
  encoderInstalled = true;
}

export async function createAudioStreamingSidecar(
  audio: Buffer,
  mediaKey: Uint8Array,
  fileEncSha256: Uint8Array,
): Promise<Buffer> {
  const {iv, cipherKey, macKey} = await getMediaKeys(Buffer.from(mediaKey), 'audio');
  if (!iv || !cipherKey || !macKey) {
    throw new Error('تعذر اشتقاق مفاتيح تشفير الصوت للملصق.');
  }

  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const encrypted = Buffer.concat([cipher.update(audio), cipher.final()]);
  const mac = createHmac('sha256', macKey).update(iv).update(encrypted).digest().subarray(0, 10);
  const hash = createHash('sha256').update(encrypted).update(mac).digest();

  if (hash.length !== fileEncSha256.length || !timingSafeEqual(hash, Buffer.from(fileEncSha256))) {
    throw new Error('فشل التحقق من سلامة الصوت المشفر للملصق.');
  }

  const parts: Buffer[] = [];
  for (let start = 0; start < encrypted.length; start += SIDECAR_CHUNK) {
    const previous = start === 0 ? iv : encrypted.subarray(start - 16, start);
    const chunk = encrypted.subarray(start, start + SIDECAR_CHUNK);
    parts.push(createHmac('sha256', macKey).update(previous).update(chunk).digest().subarray(0, 10));
  }
  return Buffer.concat(parts);
}

function withTimeout<T>(promise: Promise<T>, ms: number, errorMessage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(errorMessage)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export async function sendNativeSoundSticker(
  socket: WASocket,
  jid: string,
  input: {
    stickerWebp: Buffer;
    audioOgg: Buffer;
    durationSec: number;
    quoted?: WAMessage;
  },
): Promise<{messageId: string | null}> {
  if (!socket.user?.id) {
    throw new Error('حساب واتساب غير جاهز للإرسال.');
  }

  installSoundStickerEncoder();

  const uploadOptions = {
    upload: socket.waUploadToServer,
    mediaUploadTimeoutMs: 30_000,
  };

  const seconds = Math.max(1, Math.min(20, Math.ceil(input.durationSec || 3)));

  const [visual, sound] = await withTimeout(
    Promise.all([
      prepareWAMessageMedia(
        {
          sticker: input.stickerWebp,
          isAnimated: true,
          width: 512,
          height: 512,
        },
        uploadOptions,
      ),
      prepareWAMessageMedia(
        {
          audio: input.audioOgg,
          mimetype: 'audio/ogg; codecs=opus',
          seconds,
        },
        uploadOptions,
      ),
    ]),
    35_000,
    'انتهت مهلة رفع الملصق والصوت إلى خادم واتساب؛ يرجى المحاولة مرة أخرى.',
  );

  if (!visual.stickerMessage) {
    throw new Error('فشل تجهيز ملف الملصق للرفع على واتساب.');
  }
  const audioMessage = sound.audioMessage;
  if (!audioMessage?.mediaKey || !audioMessage.fileEncSha256) {
    throw new Error('فشل تجهيز مسار الصوت لدمجه داخل الملصق.');
  }

  audioMessage.streamingSidecar = await createAudioStreamingSidecar(
    input.audioOgg,
    audioMessage.mediaKey,
    audioMessage.fileEncSha256,
  );
  audioMessage.seconds = seconds;
  // WhatsApp Sound Stickers require ptt to be unset/false
  delete audioMessage.ptt;

  const message = generateWAMessageFromContent(jid, visual, {
    userJid: socket.user.id,
    quoted: input.quoted,
  });

  const content = message.message as MarkedMessage | null | undefined;
  if (!content?.stickerMessage || !message.key.id) {
    throw new Error('تعذر بناء رسالة الملصق الناطق.');
  }

  content.stickerMessage.isAnimated = true;
  content.stickerMessage.width = 512;
  content.stickerMessage.height = 512;
  content[SOUND_STICKER_BYTES] = buildSoundStickerWrapper(content.stickerMessage, audioMessage);

  await withTimeout(
    socket.relayMessage(jid, content, {messageId: message.key.id}),
    25_000,
    'انتهت مهلة إرسال الملصق على واتساب؛ تأكد من استقرار الاتصال وحاول مجدداً.',
  );
  return {messageId: message.key.id || null};
}
