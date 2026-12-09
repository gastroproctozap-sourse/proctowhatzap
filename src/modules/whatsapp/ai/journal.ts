import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";

export type Receipt = { status: string; decision?: string; response?: string; outgoingId?: string; errorCode?: string };
export type ChatState = { human: boolean; botIds: string[]; humanSince?: string };
export const HUMAN_PAUSE_TTL_MS = Number(process.env.WHATSAPP_HUMAN_PAUSE_TTL_MS) || 60 * 60 * 1000;
export function humanPauseActive(chat: ChatState | null | undefined, now = Date.now()): boolean {
  if (!chat?.human) return false;
  const since = chat.humanSince ? Date.parse(chat.humanSince) : NaN;
  if (!Number.isFinite(since)) return false;
  return now - since < HUMAN_PAUSE_TTL_MS;
}
export type HumanReferral = { jid: string; messageId: string; createdAt: string };
type ResponseJournalOptions = { requireExistingSafeRoot?: boolean };
export function scopedId(...parts: string[]) {
  const h = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
export class ResponseJournal {
  constructor(
    private root: string,
    private secret: string,
    private options: ResponseJournalOptions = {},
  ) {
    if (!secret) throw new Error("JOURNAL_SECRET_REQUIRED");
    this.root = path.resolve(root);
  }
  private file(key: string) { return path.join(this.root, createHash("sha256").update(key).digest("hex") + ".json"); }
  private async assertSafePath(target: string, expected: "file" | "directory") {
    if (!this.options.requireExistingSafeRoot) return false;
    await this.assertSafeRoot();
    const relative = path.relative(this.root, target);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("JOURNAL_PATH_UNSAFE");
    }
    try {
      const stats = await fs.lstat(target);
      const canonical = await fs.realpath(target);
      const normalize = (value: string) => path.resolve(value).replace(/[\\/]+$/, "").toLowerCase();
      if (
        stats.isSymbolicLink() ||
        normalize(canonical) !== normalize(target) ||
        (expected === "file" ? !stats.isFile() : !stats.isDirectory())
      ) {
        throw new Error("JOURNAL_PATH_UNSAFE");
      }
      return true;
    } catch (error) {
      if (error instanceof Error && error.message === "JOURNAL_PATH_UNSAFE") throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw new Error("JOURNAL_PATH_UNSAFE");
    }
  }
  private async assertSafeRoot() {
    if (!this.options.requireExistingSafeRoot) return;
    try {
      const stats = await fs.lstat(this.root);
      const canonical = await fs.realpath(this.root);
      const normalize = (value: string) => path.resolve(value).replace(/[\\/]+$/, "").toLowerCase();
      if (
        stats.isSymbolicLink() ||
        !stats.isDirectory() ||
        normalize(canonical) !== normalize(this.root)
      ) {
        throw new Error("JOURNAL_PATH_UNSAFE");
      }
    } catch (error) {
      if (error instanceof Error && error.message === "JOURNAL_PATH_UNSAFE") throw error;
      throw new Error("JOURNAL_ROOT_UNAVAILABLE");
    }
  }
  async read<T>(key: string): Promise<T | null> {
    const file = this.file(key);
    if (!(await this.assertSafePath(file, "file")) && this.options.requireExistingSafeRoot) return null;
    let raw;
    try { raw = await fs.readFile(file, "utf8"); } catch(e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw new Error("JOURNAL_READ_FAILED"); }
    try {
      const envelope = JSON.parse(raw); const cipher = createDecipheriv("aes-256-gcm", createHash("sha256").update(this.secret).digest(), Buffer.from(envelope.iv,"base64"));
      cipher.setAAD(Buffer.from(key)); cipher.setAuthTag(Buffer.from(envelope.tag,"base64"));
      return JSON.parse(Buffer.concat([cipher.update(Buffer.from(envelope.data,"base64")),cipher.final()]).toString("utf8"));
    } catch { throw new Error("JOURNAL_INTEGRITY_FAILED"); }
  }
  async write(key: string, value: unknown) {
    if (this.options.requireExistingSafeRoot) await this.assertSafeRoot();
    else await fs.mkdir(this.root, { recursive: true });
    const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm",createHash("sha256").update(this.secret).digest(),iv); cipher.setAAD(Buffer.from(key));
    const data = Buffer.concat([cipher.update(JSON.stringify(value),"utf8"),cipher.final()]);
    const target = this.file(key);
    await this.assertSafePath(target, "file");
    const tmp = target + "." + randomUUID() + ".tmp";
    const file = await fs.open(tmp,"wx",0o600);
    try { await file.writeFile(JSON.stringify({iv:iv.toString("base64"),tag:cipher.getAuthTag().toString("base64"),data:data.toString("base64")})); await file.sync(); } finally { await file.close(); }
    await this.assertSafePath(target, "file");
    const transient = new Set(["EPERM", "EACCES", "EBUSY"]);
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 8; attempt++) {
      try { await fs.rename(tmp, target); lastErr = null; break; }
      catch (e) {
        lastErr = e;
        if (!transient.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
        await new Promise(r => setTimeout(r, 75 + attempt * 25));
      }
    }
    if (lastErr) { await fs.unlink(tmp).catch(() => {}); throw lastErr; }
  }
  private humanReferralIndexKey(sessionId: string) {
    return JSON.stringify(["human-referrals", sessionId]);
  }
  async addHumanReferral(sessionId: string, jid: string, messageId: string) {
    if (!sessionId || !jid || !messageId) throw new Error("HUMAN_REFERRAL_INVALID");
    const key = this.humanReferralIndexKey(sessionId);
    await this.locked(key, async () => {
      const current = await this.read<HumanReferral[]>(key);
      if (current !== null && (!Array.isArray(current) || current.some(
        entry => !entry || typeof entry.jid !== "string" || typeof entry.messageId !== "string" || typeof entry.createdAt !== "string"
      ))) {
        throw new Error("HUMAN_REFERRAL_INDEX_INVALID");
      }
      const referrals = current ?? [];
      const existing = referrals.find(entry => entry.jid === jid && entry.messageId === messageId);
      if (existing) return;
      const next = referrals.filter(entry => entry.jid !== jid);
      next.push({ jid, messageId, createdAt: new Date().toISOString() });
      await this.write(key, next);
    });
  }
  async listHumanReferrals(sessionId: string): Promise<HumanReferral[]> {
    if (!sessionId) throw new Error("HUMAN_REFERRAL_INVALID");
    const current = await this.read<HumanReferral[]>(this.humanReferralIndexKey(sessionId));
    if (current === null) return [];
    if (!Array.isArray(current) || current.some(
      entry => !entry || typeof entry.jid !== "string" || typeof entry.messageId !== "string" || typeof entry.createdAt !== "string"
    )) {
      throw new Error("HUMAN_REFERRAL_INDEX_INVALID");
    }
    return current.map(entry => ({ ...entry }));
  }
  async removeHumanReferral(sessionId: string, jid: string) {
    if (!sessionId || !jid) throw new Error("HUMAN_REFERRAL_INVALID");
    const key = this.humanReferralIndexKey(sessionId);
    await this.locked(key, async () => {
      const current = await this.read<HumanReferral[]>(key);
      if (current === null) return;
      if (!Array.isArray(current) || current.some(
        entry => !entry || typeof entry.jid !== "string" || typeof entry.messageId !== "string" || typeof entry.createdAt !== "string"
      )) {
        throw new Error("HUMAN_REFERRAL_INDEX_INVALID");
      }
      await this.write(key, current.filter(entry => entry.jid !== jid));
    });
  }
  async locked<T>(scope: string, work: () => Promise<T>): Promise<T> {
    if (this.options.requireExistingSafeRoot) await this.assertSafeRoot();
    else await fs.mkdir(this.root,{recursive:true});
    const lock = this.file("lock:"+scope)+".lock"; const token=randomUUID(); const deadline=Date.now()+120000;
    for (;;) {
      try { await fs.mkdir(lock); await fs.writeFile(path.join(lock,"owner"),JSON.stringify({pid:process.pid,token}),{flag:"wx"}); break; }
      catch(e) {
        if ((e as NodeJS.ErrnoException).code!=="EEXIST") throw new Error("JOURNAL_LOCK_FAILED");
        try {
          if (this.options.requireExistingSafeRoot && !(await this.assertSafePath(lock, "directory"))) {
            throw new Error("JOURNAL_LOCK_FAILED");
          }
          const ownerPath = path.join(lock,"owner");
          if (this.options.requireExistingSafeRoot && !(await this.assertSafePath(ownerPath, "file"))) {
            throw new Error("JOURNAL_LOCK_FAILED");
          }
          const owner=JSON.parse(await fs.readFile(ownerPath,"utf8"));
          try { process.kill(owner.pid,0); } catch(dead) {
            if ((dead as NodeJS.ErrnoException).code==="ESRCH") throw new Error("JOURNAL_ORPHANED_REVIEW_REQUIRED");
          }
        } catch (error) { if(error instanceof Error && error.message==="JOURNAL_ORPHANED_REVIEW_REQUIRED")throw error; }
        if(Date.now()>deadline) throw new Error("JOURNAL_BUSY_REVIEW_REQUIRED");
        await new Promise(resolve=>setTimeout(resolve,25));
      }
    }
    try { return await work(); } finally {
      if (this.options.requireExistingSafeRoot) {
        await this.assertSafePath(lock, "directory");
        await this.assertSafePath(path.join(lock,"owner"), "file");
      }
      const owner=JSON.parse(await fs.readFile(path.join(lock,"owner"),"utf8"));
      if(owner.token===token){await fs.unlink(path.join(lock,"owner"));await fs.rmdir(lock);}
    }
  }
}

export function createResponseJournal() {
  return new ResponseJournal(path.join(process.cwd(),"data/whatsapp-ai"),process.env.AUTH_SECRET || "");
}
