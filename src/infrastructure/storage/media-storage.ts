import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/** Pasta local dos ficheiros carregados (em produção troca-se por armazenamento de objectos, ex.: R2/S3). */
export const MEDIA_DIR = resolve(process.cwd(), 'uploads');
export const MEDIA_PREFIX = '/media/';

export type MediaKind = 'photo' | 'video' | 'model';

export interface StoredMedia { url: string; slot: 'imageUrl' | 'videoUrl' | 'modelGlbUrl' | 'modelUsdzUrl'; size: number }

export class MediaRejected extends Error {}

/** Tipos aceites por espaço, identificados pelos primeiros bytes do ficheiro (não pelo nome nem pelo Content-Type). */
const RULES: Record<MediaKind, { maxBytes: number; label: string }> = {
  photo: { maxBytes: 5 * 1024 * 1024, label: 'JPG, PNG ou WebP até 5 MB' },
  video: { maxBytes: 40 * 1024 * 1024, label: 'MP4 até 40 MB' },
  model: { maxBytes: 25 * 1024 * 1024, label: 'GLB (ou USDZ para iPhone) até 25 MB' },
};

function sniff(buf: Buffer): { ext: string; kind: MediaKind; slot: StoredMedia['slot'] } | null {
  const ascii = (from: number, to: number) => buf.subarray(from, to).toString('latin1');
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', kind: 'photo', slot: 'imageUrl' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', kind: 'photo', slot: 'imageUrl' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { ext: 'webp', kind: 'photo', slot: 'imageUrl' };
  if (ascii(4, 8) === 'ftyp') return { ext: 'mp4', kind: 'video', slot: 'videoUrl' };
  if (ascii(0, 4) === 'glTF') return { ext: 'glb', kind: 'model', slot: 'modelGlbUrl' };
  // USDZ é um ZIP sem compressão cujo primeiro ficheiro é um .usd*
  if (ascii(0, 4) === 'PK\x03\x04' && /\.usd[ac]?$/.test(ascii(30, 30 + buf.readUInt16LE(26)))) return { ext: 'usdz', kind: 'model', slot: 'modelUsdzUrl' };
  return null;
}

@Injectable()
export class LocalMediaStorage {
  private readonly publicBase = (process.env.PUBLIC_API_URL ?? `http://localhost:${process.env.PORT ?? 3001}`).replace(/\/$/, '');

  async save(tenantId: string, kind: MediaKind, data: Buffer): Promise<StoredMedia> {
    const rule = RULES[kind];
    if (data.length === 0) throw new MediaRejected('O ficheiro está vazio.');
    if (data.length > rule.maxBytes) throw new MediaRejected(`Ficheiro demasiado grande. Aceita-se ${rule.label}.`);
    const type = data.length >= 32 ? sniff(data) : null;
    if (!type || type.kind !== kind) throw new MediaRejected(`Formato não suportado. Aceita-se ${rule.label}.`);

    const dir = join(MEDIA_DIR, tenantId);
    await mkdir(dir, { recursive: true });
    const name = `${randomUUID()}.${type.ext}`;
    await writeFile(join(dir, name), data, { flag: 'wx' });
    return { url: `${this.publicBase}${MEDIA_PREFIX}${tenantId}/${name}`, slot: type.slot, size: data.length };
  }

  /** O endereço é um ficheiro deste armazenamento, deste restaurante? */
  owns(tenantId: string, url: string): boolean {
    const prefix = `${this.publicBase}${MEDIA_PREFIX}${tenantId}/`;
    return url.startsWith(prefix) && /^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(url.slice(prefix.length));
  }

  /** Apaga um ficheiro antigo se for deste armazenamento e deste tenant (URLs externos ficam intactos). */
  async remove(tenantId: string, url: string | null | undefined): Promise<void> {
    if (!url) return;
    const prefix = `${this.publicBase}${MEDIA_PREFIX}${tenantId}/`;
    if (!url.startsWith(prefix)) return;
    const name = url.slice(prefix.length);
    if (!/^[0-9a-f-]{36}\.(jpg|png|webp|mp4|glb|usdz)$/.test(name)) return;
    await unlink(join(MEDIA_DIR, tenantId, name)).catch(() => undefined);
  }
}
