import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface PendingAtomicYamlWrite {
  readonly fullPath: string;
  readonly content: string;
}

export function writeFileAtomicUtf8(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const suffix = randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${suffix}`);
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function writeFileAtomicBuffer(filePath: string, content: Buffer): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const suffix = randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${suffix}`);
  fs.writeFileSync(tmpPath, content);
  fs.renameSync(tmpPath, filePath);
}

export function applyYamlWritesWithRollback(
  pendingWrites: readonly PendingAtomicYamlWrite[],
  writeFileFn: (filePath: string, content: string) => void,
  operationLabel: string
): string[] {
  if (pendingWrites.length === 0) {
    return [];
  }

  const writtenYamlFiles: string[] = [];
  const byteSnapshot = new Map<string, Buffer | null>();
  for (const item of pendingWrites) {
    byteSnapshot.set(item.fullPath, fs.existsSync(item.fullPath) ? fs.readFileSync(item.fullPath) : null);
  }

  try {
    for (const item of pendingWrites) {
      writeFileFn(item.fullPath, item.content);
      writtenYamlFiles.push(item.fullPath);
    }
  } catch (writeErr: unknown) {
    let rollbackNote = '';
    try {
      let restored = 0;
      for (const [filePath, origBytes] of byteSnapshot) {
        if (origBytes === null) {
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            restored += 1;
          }
        } else if (!fs.existsSync(filePath) || !fs.readFileSync(filePath).equals(origBytes)) {
          writeFileAtomicBuffer(filePath, origBytes);
          restored += 1;
        }
      }
      rollbackNote = ` Rollback succeeded: ${restored} YAML file(s) restored byte-for-byte.`;
    } catch (rbErr: unknown) {
      const rbDetail = rbErr instanceof Error ? rbErr.message : String(rbErr);
      rollbackNote = ` Rollback FAILED: ${rbDetail}.`;
    }
    const detail = writeErr instanceof Error ? writeErr.message : String(writeErr);
    throw new Error(`${operationLabel} write failed: ${detail}.${rollbackNote}`, { cause: writeErr });
  }

  return writtenYamlFiles.toSorted((a, b) => a.localeCompare(b));
}
